"""LLM calls: primary reader, independent verifier, explainer, chat and voice transcription.

Providers
* **Gemini (default).** One ``GEMINI_API_KEY`` (Google AI Studio, free tier)
  runs all four jobs. The cross-check is done by two *different* Gemini
  models: ``GEMINI_PRIMARY_MODEL`` reads the report (and explains and chats),
  ``GEMINI_VERIFIER_MODEL`` reads the same document independently.
* **Claude (optional).** With ``ANTHROPIC_API_KEY`` set and
  ``PRIMARY_PROVIDER=claude`` (or with an Anthropic key and no Gemini key),
  Claude reads, explains and chats; the verifier is then Gemini when a Gemini
  key is set, otherwise Claude Sonnet (``CLAUDE_VERIFIER_MODEL``).
* With no key at all, AI routes return a clean ``not_configured`` error.
* Voice questions are transcribed by the primary Gemini model even when Claude
  is the primary provider; without a Gemini key transcription is
  ``not_configured``. Audio and transcripts are never cached or logged.

Free-tier robustness (Gemini): one short retry with backoff on 429/503, quota
errors mapped to HTTP 429 ``rate_limited``; when the primary model stays busy or
out of quota, reading/explaining/chat fall back once to
``GEMINI_FALLBACK_MODEL`` (never the verifier's model, and never for the
verifier itself, so the cross-check stays independent); and a small in-memory LRU cache of
successful answers (extraction keyed by a hash of the file bytes + model ids,
explanation keyed by a hash of the prompt built from the request body) so a
repeated demo run does not burn quota. The cache lives in process memory only,
is never written to disk, holds at most ``LLM_CACHE_SIZE`` entries (default
100) and drops entries after ``LLM_CACHE_TTL_SECONDS`` (default 3600).

Nothing in this module logs prompts, images, audio, values or model output.
"""

from __future__ import annotations

import asyncio
import base64
import functools
import hashlib
import json
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from typing import Any, AsyncIterator, Awaitable, Callable, Optional, TypeVar

import anthropic
from pydantic import BaseModel, ValidationError

from . import prompts
from .schemas import ExplainLLM, ExtractedPanel, TranscriptLLM

log = logging.getLogger("lablens.llm")

FALLBACK_BETA = "server-side-fallback-2026-07-01"
M = TypeVar("M", bound=BaseModel)
T = TypeVar("T")

# Defaults chosen from the Gemini API model + pricing pages (Dec 2026): all are
# stable, on the free tier ("Free of charge"), accept images and PDF, and
# support structured output. Primary and verifier differ in generation and
# size (Gemini 4 vs a 3.5 Flash-Lite), so their misreadings are less
# correlated. Flash-Lite models were also the ones reliably available in a
# live test on 2026-12-02, when gemini-3.8-flash / gemini-3.6-flash returned
# 503 "high demand".
DEFAULT_GEMINI_PRIMARY = "gemini-4-hydrogen"
DEFAULT_GEMINI_VERIFIER = "gemini-3.5-flash-lite"
# Used for reading, explaining and chat only when the primary model stays
# overloaded (503), times out or is out of quota (429) after the retry. Its own
# free-tier quota. Never used by the verifier (it must stay independent), and
# never the verifier's model.
DEFAULT_GEMINI_FALLBACK = "gemini-3.1-flash-lite"


# --------------------------------------------------------------------------
# Configuration (read at call time so tests and /api/health see env changes)
# --------------------------------------------------------------------------


def _env(name: str, default: str) -> str:
    value = (os.getenv(name) or "").strip()
    return value or default


def gemini_primary_model() -> str:
    return _env("GEMINI_PRIMARY_MODEL", DEFAULT_GEMINI_PRIMARY)


def gemini_verifier_model() -> str:
    return _env("GEMINI_VERIFIER_MODEL", DEFAULT_GEMINI_VERIFIER)


def gemini_fallback_model() -> Optional[str]:
    """GEMINI_FALLBACK_MODEL; "none"/"off" disables the fallback."""
    value = _env("GEMINI_FALLBACK_MODEL", DEFAULT_GEMINI_FALLBACK)
    return None if value.lower() in ("none", "off", "0", "false", "no") else value


def claude_model() -> str:
    return _env("CLAUDE_MODEL", "claude-opus-5-5")


def claude_verifier_model() -> str:
    return _env("CLAUDE_VERIFIER_MODEL", "claude-sonnet-5-5")


def _effort(name: str, default: str) -> str:
    value = os.getenv(name, default)
    return value if value in ("low", "medium", "high", "xhigh", "max") else default


def _gemini_timeout_ms() -> int:
    """Per-attempt HTTP timeout (GEMINI_TIMEOUT_SECONDS, default 90)."""
    try:
        seconds = float(os.getenv("GEMINI_TIMEOUT_SECONDS", "90"))
    except ValueError:
        seconds = 90.0
    return int(max(5.0, seconds) * 1000)


def _gemini_thinking_level() -> Optional[str]:
    """GEMINI_THINKING_LEVEL: low (default) | medium | high | xhigh | default.

    "low" keeps answers fast on the free tier: in a live test an explanation
    took ~20 s at low vs ~90 s at gemini-4-hydrogen's own default, with the
    same transcription and comparable text. "default" sends no thinking config.
    """
    value = (os.getenv("GEMINI_THINKING_LEVEL") or "low").strip().lower()
    if value == "default":
        return None
    return value.upper() if value in ("low", "medium", "high", "xhigh") else "LOW"


def has_claude() -> bool:
    return bool(os.getenv("ANTHROPIC_API_KEY"))


def has_gemini() -> bool:
    return bool(os.getenv("GEMINI_API_KEY"))


def primary_kind() -> str:
    """Provider for reading, explaining and chat: "gemini" (default) or "claude".

    Claude is used when ``PRIMARY_PROVIDER=claude`` and an Anthropic key is
    set, or when an Anthropic key is the only key. Otherwise Gemini (which
    reports ``not_configured`` if its key is missing too).
    """
    wanted = (os.getenv("PRIMARY_PROVIDER") or "gemini").strip().lower()
    if has_claude() and (wanted == "claude" or not has_gemini()):
        return "claude"
    return "gemini"


def verifier_kind() -> str:
    """Which verifier /api/extract will use: "gemini", "claude" or "none"."""
    if has_gemini():
        return "gemini"
    if primary_kind() == "claude":
        return "claude"
    return "none"


def _fallback_enabled() -> bool:
    return os.getenv("CLAUDE_REFUSAL_FALLBACK", "1").strip().lower() not in ("0", "false", "no", "off")


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------


class LLMError(Exception):
    """An error that maps to a contract error response."""

    def __init__(self, code: str, message: str, status: int = 502):
        super().__init__(code)
        self.code = code
        self.message = message
        self.status = status


RATE_LIMITED_MESSAGE = "The AI service is busy right now (free-tier limit). Please wait a minute and try again."
DAILY_QUOTA_MESSAGE = (
    "Today's free AI quota is used up. It resets at midnight Pacific time; demo data still works meanwhile."
)


def _translate(exc: Exception) -> LLMError:
    """Anthropic SDK exception -> LLMError."""
    # Most specific first: RateLimitError is a subclass of APIStatusError.
    if isinstance(exc, anthropic.RateLimitError):
        return LLMError("rate_limited", "The AI service is busy right now. Please try again in a minute.", 429)
    if isinstance(exc, anthropic.APIStatusError):
        log.warning("Anthropic API status error %s", exc.status_code)
        return LLMError("upstream_error", "The AI service returned an error. Please try again.", 502)
    if isinstance(exc, anthropic.APIConnectionError):
        return LLMError("upstream_unavailable", "Could not reach the AI service. Please try again.", 503)
    log.warning("Anthropic SDK error %s", type(exc).__name__)
    return LLMError("upstream_error", "The AI service returned an unexpected answer. Please try again.", 502)


def _transport_errors() -> tuple[type[BaseException], ...]:
    out: list[type[BaseException]] = []
    for mod in ("httpx", "httpx2"):
        try:
            out.append(__import__(mod).TransportError)
        except Exception:  # pragma: no cover - optional dependency
            pass
    return tuple(out)


_TRANSPORT_ERRORS = _transport_errors()


def _gemini_status(exc: BaseException) -> Optional[int]:
    """HTTP status of a google-genai APIError (None for other exceptions)."""
    from google.genai import errors as genai_errors

    if isinstance(exc, genai_errors.APIError):
        code = exc.code
        if not code and exc.status == "RESOURCE_EXHAUSTED":
            code = 429
        try:
            return int(code) if code else None
        except (TypeError, ValueError):
            return None
    return None


def _is_daily_quota(exc: BaseException) -> bool:
    """True when a 429 says a per-day quota is exhausted (retrying soon is pointless)."""
    try:
        blob = json.dumps(getattr(exc, "details", None), default=str)
    except Exception:
        return False
    return bool(re.search(r"per_?day|PerDay", blob))


def _retry_after(exc: BaseException) -> Optional[float]:
    """Seconds from a google.rpc.RetryInfo detail, if present."""
    details = getattr(exc, "details", None)
    err = details.get("error", details) if isinstance(details, dict) else None
    for item in (err or {}).get("details", []) if isinstance(err, dict) else []:
        if isinstance(item, dict) and str(item.get("@type", "")).endswith("RetryInfo"):
            m = re.fullmatch(r"\s*([\d.]+)s\s*", str(item.get("retryDelay", "")))
            if m:
                return float(m.group(1))
    return None


def _translate_gemini(exc: BaseException) -> LLMError:
    """google-genai exception -> LLMError (never echoes upstream text)."""
    if isinstance(exc, LLMError):
        return exc
    status = _gemini_status(exc)
    if status == 429:
        return LLMError("rate_limited", DAILY_QUOTA_MESSAGE if _is_daily_quota(exc) else RATE_LIMITED_MESSAGE, 429)
    if status in (500, 502, 503, 504):
        log.warning("Gemini API status error %s", status)
        return LLMError("upstream_unavailable", "The AI service is overloaded right now. Please try again.", 503)
    if status in (401, 403):
        log.warning("Gemini API status error %s", status)
        return LLMError("upstream_error", "The AI service rejected the server's API key.", 502)
    if status == 404:
        log.warning("Gemini API status error 404 (model id?)")
        return LLMError("upstream_error", "The configured AI model is not available.", 502)
    if status is not None:
        log.warning("Gemini API status error %s", status)
        return LLMError("upstream_error", "The AI service returned an error. Please try again.", 502)
    if _TRANSPORT_ERRORS and isinstance(exc, _TRANSPORT_ERRORS):
        return LLMError("upstream_unavailable", "Could not reach the AI service. Please try again.", 503)
    log.warning("Gemini SDK error %s", type(exc).__name__)
    return LLMError("upstream_error", "The AI service returned an unexpected answer. Please try again.", 502)


def _retry_delay_seconds() -> float:
    try:
        return max(0.0, float(os.getenv("GEMINI_RETRY_DELAY_SECONDS", "2")))
    except ValueError:
        return 2.0


MAX_RETRY_WAIT = 10.0  # never stall a request longer than this for a retry


def _retry_wait(exc: BaseException) -> Optional[float]:
    """Seconds to wait before the single retry, or None when not retryable."""
    status = _gemini_status(exc)
    if status not in (429, 503):
        return None
    if status == 429 and _is_daily_quota(exc):
        return None
    wait = _retry_after(exc)
    if wait is None:
        wait = _retry_delay_seconds()
    return wait if wait <= MAX_RETRY_WAIT else None


async def _with_retry(call: Callable[[], Awaitable[T]]) -> T:
    """Run ``call``; on 429/503 wait briefly and try exactly once more."""
    try:
        return await call()
    except Exception as exc:
        wait = _retry_wait(exc)
        if wait is None:
            raise _translate_gemini(exc) from None
        log.info("Gemini %s, retrying once in %.1fs", _gemini_status(exc), wait)
    await asyncio.sleep(wait)
    try:
        return await call()
    except Exception as exc:
        raise _translate_gemini(exc) from None


# --------------------------------------------------------------------------
# In-memory LRU cache (never written to disk)
# --------------------------------------------------------------------------


class AnswerCache:
    """Tiny thread-safe LRU with TTL for validated pydantic answers."""

    def __init__(self) -> None:
        self._data: OrderedDict[str, tuple[float, BaseModel]] = OrderedDict()
        self._lock = threading.Lock()

    @staticmethod
    def max_size() -> int:
        try:
            return max(0, int(os.getenv("LLM_CACHE_SIZE", "100")))
        except ValueError:
            return 100

    @staticmethod
    def ttl() -> float:
        try:
            return max(0.0, float(os.getenv("LLM_CACHE_TTL_SECONDS", "3600")))
        except ValueError:
            return 3600.0

    def get(self, key: str) -> Optional[BaseModel]:
        with self._lock:
            hit = self._data.get(key)
            if hit is None:
                return None
            stored, value = hit
            if time.monotonic() - stored >= self.ttl():
                del self._data[key]
                return None
            self._data.move_to_end(key)
            return value.model_copy(deep=True)

    def put(self, key: str, value: BaseModel) -> None:
        size = self.max_size()
        if size == 0:
            return
        with self._lock:
            self._data[key] = (time.monotonic(), value.model_copy(deep=True))
            self._data.move_to_end(key)
            while len(self._data) > size:
                self._data.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()

    def __len__(self) -> int:
        return len(self._data)


CACHE = AnswerCache()


def _cache_key(*parts: Any) -> str:
    h = hashlib.sha256()
    for part in parts:
        data = part if isinstance(part, bytes) else str(part).encode("utf-8")
        h.update(hashlib.sha256(data).digest())
    return h.hexdigest()


def _files_key(job: str, provider: str, model: str, files: "Files") -> str:
    parts: list[Any] = [job, provider, model, _gemini_thinking_level() if provider == "gemini" else ""]
    for data, media_type in files:
        parts += [media_type, data]
    return _cache_key(*parts)


async def _cached(key: str, output: type[M], produce: Callable[[], Awaitable[M]]) -> M:
    hit = CACHE.get(key)
    if isinstance(hit, output):
        return hit
    value = await produce()
    CACHE.put(key, value)
    return value


# --------------------------------------------------------------------------
# Clients
# --------------------------------------------------------------------------


@functools.lru_cache(maxsize=1)
def _anthropic_client() -> anthropic.AsyncAnthropic:
    return anthropic.AsyncAnthropic()


def _claude() -> anthropic.AsyncAnthropic:
    if not has_claude():
        raise LLMError("not_configured", "The server has no ANTHROPIC_API_KEY configured.", 503)
    return _anthropic_client()


def _messages_api(client: anthropic.AsyncAnthropic):
    """Messages namespace plus extra kwargs.

    With CLAUDE_REFUSAL_FALLBACK on (default), requests go through the beta
    namespace with the server-side refusal fallback ("default" routing).
    """
    if _fallback_enabled():
        return client.beta.messages, {"betas": [FALLBACK_BETA], "fallbacks": "default"}
    return client.messages, {}


@functools.lru_cache(maxsize=1)
def _gemini_client():
    from google import genai
    from google.genai import types

    return genai.Client(
        api_key=os.environ["GEMINI_API_KEY"], http_options=types.HttpOptions(timeout=_gemini_timeout_ms())
    )


def _gemini():
    if not has_gemini():
        raise LLMError("not_configured", "The server has no GEMINI_API_KEY configured.", 503)
    return _gemini_client()


# --------------------------------------------------------------------------
# Claude: structured output
# --------------------------------------------------------------------------

Files = list[tuple[bytes, str]]  # (data, media_type)


def _claude_content(files: Files) -> list[dict]:
    blocks: list[dict] = []
    is_pdf = any(mt == "application/pdf" for _, mt in files)
    for data, media_type in files:
        b64 = base64.standard_b64encode(data).decode("ascii")
        if media_type == "application/pdf":
            blocks.append({"type": "document", "source": {"type": "base64", "media_type": media_type, "data": b64}})
        else:
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": media_type, "data": b64}})
    blocks.append({"type": "text", "text": prompts.extraction_user_text(len(files), is_pdf)})
    return blocks


def _json_format(model_cls: type[BaseModel]) -> dict:
    """Structured-output format for ``output_config`` (SDK's public schema transform)."""
    return {"type": "json_schema", "schema": anthropic.transform_schema(model_cls.model_json_schema())}


async def _structured_call(
    *,
    model: str,
    effort: str,
    system: str,
    content,
    output: type[M],
    refused_message: str,
) -> M:
    """One Claude request with structured output.

    Uses ``messages.create`` + ``output_config.format`` (not ``.parse``) so that
    ``stop_reason`` is checked *before* the body is parsed: a refusal or a
    truncated answer is not valid JSON and must become a clean error.
    """
    client = _claude()
    api, extra = _messages_api(client)
    try:
        resp = await api.create(
            model=model,
            max_tokens=16000,
            system=system,
            output_config={"effort": effort, "format": _json_format(output)},
            messages=[{"role": "user", "content": content}],
            **extra,
        )
    except anthropic.APIError as exc:
        raise _translate(exc) from None
    if resp.stop_reason == "refusal":
        raise LLMError("refused", refused_message, 422)
    if resp.stop_reason == "max_tokens":
        raise LLMError("incomplete", "The answer was cut off. Please try again with fewer pages or values.", 422)
    # With a server-side fallback the content can hold a declined partial text
    # before the fallback model's answer, so take the last text block that validates.
    texts = [b.text for b in resp.content if getattr(b, "type", None) == "text" and b.text]
    for text in reversed(texts):
        try:
            return output.model_validate_json(text)
        except ValidationError:
            continue
    log.warning("Structured output did not validate (stop_reason=%s)", resp.stop_reason)
    raise LLMError("bad_output", "The AI returned an unreadable answer. Please try again.", 502)


async def _claude_extract(files: Files, model: str, effort: str) -> ExtractedPanel:
    return await _structured_call(
        model=model,
        effort=effort,
        system=prompts.EXTRACTION_SYSTEM,
        content=_claude_content(files),
        output=ExtractedPanel,
        refused_message="The AI declined to read this document. Please try another photo.",
    )


# --------------------------------------------------------------------------
# Gemini: structured output
# --------------------------------------------------------------------------

_BLOCKED = {
    "SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "IMAGE_SAFETY",
    "IMAGE_PROHIBITED_CONTENT", "MODEL_ARMOR", "JAILBREAK", "LANGUAGE",
}


def _enum_name(value) -> str:
    if value is None:
        return ""
    return str(getattr(value, "name", None) or getattr(value, "value", None) or value).upper()


def _gemini_config(*, system: str, schema: Optional[dict] = None):
    from google.genai import types

    kwargs: dict[str, Any] = {"system_instruction": system}
    if schema is not None:
        kwargs.update(response_mime_type="application/json", response_json_schema=schema)
    level = _gemini_thinking_level()
    if level:
        kwargs["thinking_config"] = types.ThinkingConfig(thinking_level=level)
    return types.GenerateContentConfig(**kwargs)


def _check_gemini_stop(resp, refused_message: str) -> None:
    """Raise a clean LLMError for blocked or truncated Gemini answers."""
    feedback = getattr(resp, "prompt_feedback", None)
    if feedback is not None and getattr(feedback, "block_reason", None):
        raise LLMError("refused", refused_message, 422)
    candidates = getattr(resp, "candidates", None) or []
    reason = _enum_name(getattr(candidates[0], "finish_reason", None)) if candidates else ""
    if reason in _BLOCKED:
        raise LLMError("refused", refused_message, 422)
    if reason == "MAX_TOKENS":
        raise LLMError("incomplete", "The answer was cut off. Please try again with fewer pages or values.", 422)


FALLBACK_CODES = ("rate_limited", "upstream_unavailable")


def _fallback_for(model: str, avoid: tuple[str, ...] = ()) -> Optional[str]:
    fallback = gemini_fallback_model()
    if not fallback or fallback == model or fallback in avoid:
        return None
    return fallback


async def _gemini_with_fallback(
    model: str, run: Callable[[str], Awaitable[T]], avoid: tuple[str, ...] = ()
) -> tuple[T, str]:
    """Run ``run(model)``; if it stays busy/out of quota, run it once on the fallback model.

    Returns (result, model actually used).
    """
    try:
        return await run(model), model
    except LLMError as exc:
        fallback = _fallback_for(model, avoid)
        if exc.code not in FALLBACK_CODES or not fallback:
            raise
        log.info("Gemini primary model unavailable (%s); using the fallback model", exc.code)
    return await run(fallback), fallback


async def _gemini_structured(
    *,
    model: str,
    system: str,
    contents,
    output: type[M],
    refused_message: str,
) -> M:
    client = _gemini()
    config = _gemini_config(system=system, schema=output.model_json_schema())

    async def call():
        return await client.aio.models.generate_content(model=model, contents=contents, config=config)

    resp = await _with_retry(call)
    _check_gemini_stop(resp, refused_message)
    text = getattr(resp, "text", None)
    if not text:
        log.warning("Gemini returned no text")
        raise LLMError("bad_output", "The AI returned an empty answer. Please try again.", 502)
    try:
        return output.model_validate_json(text)
    except ValidationError:
        log.warning("Gemini structured output did not validate")
        raise LLMError("bad_output", "The AI returned an unreadable answer. Please try again.", 502) from None


def _gemini_file_contents(files: Files) -> list:
    from google.genai import types

    is_pdf = any(mt == "application/pdf" for _, mt in files)
    contents: list = [types.Part.from_bytes(data=data, mime_type=mt) for data, mt in files]
    contents.append(prompts.extraction_user_text(len(files), is_pdf))
    return contents


async def _gemini_extract(files: Files, model: str) -> ExtractedPanel:
    return await _gemini_structured(
        model=model,
        system=prompts.EXTRACTION_SYSTEM,
        contents=_gemini_file_contents(files),
        output=ExtractedPanel,
        refused_message="The AI declined to read this document. Please try another photo.",
    )


# --------------------------------------------------------------------------
# Extraction
# --------------------------------------------------------------------------


FALLBACK_WARNING = (
    "The main reading model was busy, so a lighter backup model ({model}) read this report. "
    "Please compare the values with your paper carefully."
)


async def extract_primary(files: Files) -> ExtractedPanel:
    """The primary reading of the report (the values the user will confirm)."""
    if primary_kind() == "claude":
        model = claude_model()
        return await _cached(
            _files_key("extract", "claude", model, files),
            ExtractedPanel,
            lambda: _claude_extract(files, model, _effort("EXTRACT_EFFORT", "medium")),
        )
    model = gemini_primary_model()

    async def read() -> ExtractedPanel:
        # The fallback must not be the verifier's model, or the cross-check
        # would compare a model with itself.
        panel, used = await _gemini_with_fallback(
            model, lambda m: _gemini_extract(files, m), avoid=(gemini_verifier_model(),)
        )
        if used != model:
            panel.warnings.append(FALLBACK_WARNING.format(model=used))
        return panel

    return await _cached(_files_key("extract", "gemini", model, files), ExtractedPanel, read)


async def extract_verifier(files: Files) -> tuple[Optional[ExtractedPanel], str]:
    """Independent second reading. Returns (reading or None, verifier name).

    Failures here never fail the request: the caller marks rows "unverified".
    """
    kind = verifier_kind()
    if kind == "gemini":
        model = gemini_verifier_model()
        reading = await _cached(
            _files_key("verify", "gemini", model, files), ExtractedPanel, lambda: _gemini_extract(files, model)
        )
        return reading, "gemini"
    if kind == "claude":
        model = claude_verifier_model()
        reading = await _cached(
            _files_key("verify", "claude", model, files),
            ExtractedPanel,
            lambda: _claude_extract(files, model, _effort("VERIFIER_EFFORT", "medium")),
        )
        return reading, "claude"
    return None, "none"


# --------------------------------------------------------------------------
# Explanation
# --------------------------------------------------------------------------


async def explain(user_text: str) -> ExplainLLM:
    """Plain-language texts for a panel. ``user_text`` is built from the request body."""
    refused = "The AI declined to explain these results."
    if primary_kind() == "claude":
        model = claude_model()
        return await _cached(
            _cache_key("explain", "claude", model, prompts.EXPLAIN_SYSTEM, user_text),
            ExplainLLM,
            lambda: _structured_call(
                model=model,
                effort=_effort("EXPLAIN_EFFORT", "medium"),
                system=prompts.EXPLAIN_SYSTEM,
                content=user_text,
                output=ExplainLLM,
                refused_message=refused,
            ),
        )
    model = gemini_primary_model()

    async def write() -> ExplainLLM:
        out, _ = await _gemini_with_fallback(
            model,
            lambda m: _gemini_structured(
                model=m, system=prompts.EXPLAIN_SYSTEM, contents=user_text, output=ExplainLLM, refused_message=refused
            ),
        )
        return out

    return await _cached(_cache_key("explain", "gemini", model, _gemini_thinking_level(), prompts.EXPLAIN_SYSTEM, user_text), ExplainLLM, write)


# --------------------------------------------------------------------------
# Chat (streaming)
# --------------------------------------------------------------------------

CHAT_REFUSED = "The AI declined to answer this question."


async def _claude_chat_stream(system: str, messages: list[dict]) -> AsyncIterator[str]:
    client = _claude()
    api, extra = _messages_api(client)
    try:
        async with api.stream(
            model=claude_model(),
            max_tokens=16000,
            system=system,
            output_config={"effort": _effort("CHAT_EFFORT", "medium")},
            messages=messages,
            **extra,
        ) as stream:
            async for text in stream.text_stream:
                yield text
            final = await stream.get_final_message()
    except anthropic.APIError as exc:
        raise _translate(exc) from None
    if final.stop_reason == "refusal":
        raise LLMError("refused", CHAT_REFUSED, 422)


def _gemini_chat_contents(messages: list[dict]) -> list:
    from google.genai import types

    return [
        types.Content(role="model" if m["role"] == "assistant" else "user", parts=[types.Part(text=m["content"])])
        for m in messages
    ]


async def _gemini_chat_stream(system: str, messages: list[dict]) -> AsyncIterator[str]:
    client = _gemini()
    contents = _gemini_chat_contents(messages)
    config = _gemini_config(system=system)

    async def open_stream(model: str):
        stream = await client.aio.models.generate_content_stream(model=model, contents=contents, config=config)
        # Pull the first chunk inside the retried call: quota errors surface
        # here, before anything has been sent to the browser.
        iterator = stream.__aiter__()
        try:
            first = await iterator.__anext__()
        except StopAsyncIteration:
            first = None
        return first, iterator

    (first, iterator), _ = await _gemini_with_fallback(
        gemini_primary_model(), lambda m: _with_retry(lambda: open_stream(m))
    )
    last = first
    if first is not None:
        _check_gemini_stop(first, CHAT_REFUSED)
        if first.text:
            yield first.text
        try:
            async for chunk in iterator:
                last = chunk
                _check_gemini_stop(chunk, CHAT_REFUSED)
                if chunk.text:
                    yield chunk.text
        except LLMError:
            raise
        except Exception as exc:
            raise _translate_gemini(exc) from None
    if last is None:
        raise LLMError("bad_output", "The AI returned an empty answer. Please try again.", 502)


async def chat_stream(system: str, messages: list[dict]) -> AsyncIterator[str]:
    """Yield text deltas. Raises LLMError on failure (also mid-stream)."""
    stream = _claude_chat_stream if primary_kind() == "claude" else _gemini_chat_stream
    async for text in stream(system, messages):
        yield text


# --------------------------------------------------------------------------
# Speech-to-text for voice questions
# --------------------------------------------------------------------------

TRANSCRIBE_REFUSED = "The AI declined to transcribe this recording."


def transcribe_available() -> bool:
    """Transcription always runs on Gemini (also when Claude is the primary), so it needs a Gemini key."""
    return has_gemini()


async def transcribe(audio: bytes, mime_type: str, language: str) -> str:
    """Verbatim transcript of a short spoken question ("" when there is no speech).

    Runs on the primary Gemini model (busy fallback as for chat) with the usual
    retry and error mapping. Audio and transcripts are never cached or logged.
    """
    from google.genai import types

    _gemini()  # not_configured without a Gemini key, whatever the primary provider
    contents = [types.Part.from_bytes(data=audio, mime_type=mime_type), prompts.transcribe_user_text(language)]

    async def run(model: str) -> TranscriptLLM:
        try:
            return await _gemini_structured(
                model=model,
                system=prompts.TRANSCRIBE_SYSTEM,
                contents=contents,
                output=TranscriptLLM,
                refused_message=TRANSCRIBE_REFUSED,
            )
        except LLMError as exc:
            if exc.code == "incomplete":
                raise LLMError(
                    "incomplete", "The recording is too long to transcribe. Please keep it under a minute.", 422
                ) from None
            raise

    out, _ = await _gemini_with_fallback(gemini_primary_model(), run)
    text = (out.text or "").strip()
    return text if out.has_speech or text else ""


def to_json(obj) -> str:
    """Compact, deterministic JSON for prompt data blocks."""
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


__all__ = [
    "CACHE",
    "LLMError",
    "chat_stream",
    "explain",
    "extract_primary",
    "extract_verifier",
    "has_claude",
    "has_gemini",
    "primary_kind",
    "to_json",
    "transcribe",
    "transcribe_available",
    "verifier_kind",
]
