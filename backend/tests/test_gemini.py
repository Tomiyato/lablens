"""Gemini provider layer (the default) with a fake google-genai client.

No network and no real key: ``llm._gemini_client`` is replaced by an object
with the same ``client.aio.models`` surface. Responses are real
``google.genai.types`` objects, so ``.text`` and finish reasons behave like
the SDK's.
"""

import asyncio
import json

import pytest
from fastapi.testclient import TestClient
from google.genai import errors, types

from backend import llm, main, prompts
from backend.schemas import ExplainLLM, ExtractedPanel

EXTRACTED = {
    "lab_name": "Demo",
    "collected_date": "2026-11-20",
    "source_language": "ru",
    "results": [{"name": "Ферритин", "display_name_en": "Ferritin", "analyte_key": "ferritin",
                 "value_text": "8,2", "unit": "нг/мл", "ref_text": "10–120", "ref_low": 10, "ref_high": 120,
                 "printed_flag": "low"}],
    "warnings": [],
}
VERIFIED = {**EXTRACTED, "results": [{**EXTRACTED["results"][0], "value_text": "8.7"}]}
EXPLAINED = {"summary": "s", "items": [{"id": "r1", "plain": "p"}], "patterns": [], "red_flags": [],
             "changes": [], "doctor_questions": ["q"]}
IMG = [(b"\x89PNG fake", "image/png")]


def response(text=None, finish="STOP", block=None):
    parts = [types.Part(text=text)] if text is not None else []
    return types.GenerateContentResponse(
        candidates=[types.Candidate(content=types.Content(role="model", parts=parts),
                                    finish_reason=types.FinishReason(finish))],
        prompt_feedback=types.GenerateContentResponsePromptFeedback(block_reason=block) if block else None,
    )


def quota_error(per_day=False, retry_delay=None, code=429):
    details = []
    if per_day:
        details.append({"@type": "type.googleapis.com/google.rpc.QuotaFailure",
                        "violations": [{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]})
    if retry_delay:
        details.append({"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": retry_delay})
    body = {"error": {"code": code, "message": "You exceeded your current quota (secret details)",
                      "status": "RESOURCE_EXHAUSTED", "details": details}}
    return errors.ClientError(code, body)


def server_error(code=503):
    return errors.ServerError(code, {"error": {"code": code, "message": "overloaded", "status": "UNAVAILABLE"}})


class FakeGemini:
    """Records calls; ``script`` maps a model id to a list of results/exceptions (consumed in order)."""

    def __init__(self):
        self.calls = []
        self.script = {}
        self.default = {}
        outer = self

        class Models:
            async def generate_content(self, *, model, contents, config):
                outer.calls.append({"model": model, "contents": contents, "config": config})
                return outer._next(model)

            async def generate_content_stream(self, *, model, contents, config):
                outer.calls.append({"model": model, "contents": contents, "config": config, "stream": True})
                chunks = outer._next(model)

                async def gen():
                    for c in chunks:
                        if isinstance(c, BaseException):
                            raise c
                        yield c

                return gen()

        class Aio:
            models = Models()

        self.aio = Aio()

    def _next(self, model):
        queue = self.script.get(model)
        item = queue.pop(0) if queue else self.default[model]
        if isinstance(item, BaseException):
            raise item
        return item

    def models_called(self):
        return [c["model"] for c in self.calls]


@pytest.fixture
def gemini(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test")
    monkeypatch.setenv("GEMINI_RETRY_DELAY_SECONDS", "0")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "none")  # fallback has its own tests below
    fake = FakeGemini()
    fake.default = {
        llm.DEFAULT_GEMINI_PRIMARY: response(json.dumps(EXTRACTED, ensure_ascii=False)),
        llm.DEFAULT_GEMINI_VERIFIER: response(json.dumps(VERIFIED, ensure_ascii=False)),
    }
    monkeypatch.setattr(llm, "_gemini_client", lambda: fake)
    return fake


def run(coro):
    return asyncio.run(coro)


def collect(agen):
    async def go():
        return [x async for x in agen]

    return asyncio.run(go())


# ---------------------------------------------------------------- provider selection


@pytest.mark.parametrize(
    "keys,provider,primary,verifier",
    [
        ((), None, "gemini", "none"),
        (("GEMINI_API_KEY",), None, "gemini", "gemini"),
        (("GEMINI_API_KEY", "ANTHROPIC_API_KEY"), None, "gemini", "gemini"),
        (("GEMINI_API_KEY", "ANTHROPIC_API_KEY"), "claude", "claude", "gemini"),
        (("GEMINI_API_KEY",), "claude", "gemini", "gemini"),  # no Anthropic key: stays on Gemini
        (("ANTHROPIC_API_KEY",), None, "claude", "claude"),  # Anthropic key only: Claude + Sonnet verifier
        (("ANTHROPIC_API_KEY",), "claude", "claude", "claude"),
    ],
)
def test_provider_selection(monkeypatch, keys, provider, primary, verifier):
    for k in keys:
        monkeypatch.setenv(k, "test")
    if provider:
        monkeypatch.setenv("PRIMARY_PROVIDER", provider)
    assert llm.primary_kind() == primary
    assert llm.verifier_kind() == verifier


def test_health_reports_primary_and_verifier(monkeypatch):
    client = TestClient(main.app)
    assert client.get("/api/health").json() == {
        "ok": True, "verifier": "none", "primary": "gemini", "transcribe": False
    }
    monkeypatch.setenv("GEMINI_API_KEY", "test")
    assert client.get("/api/health").json() == {
        "ok": True, "verifier": "gemini", "primary": "gemini", "transcribe": True
    }
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    monkeypatch.setenv("PRIMARY_PROVIDER", "claude")
    assert client.get("/api/health").json() == {
        "ok": True, "verifier": "gemini", "primary": "claude", "transcribe": True
    }


def test_no_key_is_not_configured():
    with pytest.raises(llm.LLMError) as e:
        run(llm.explain("x"))
    assert (e.value.code, e.value.status) == ("not_configured", 503)
    assert "GEMINI_API_KEY" in e.value.message


# ---------------------------------------------------------------- extraction


def test_two_different_models_read_the_same_file(gemini):
    primary = run(llm.extract_primary(IMG))
    reading, name = run(llm.extract_verifier(IMG))
    assert primary.results[0].value_text == "8,2"
    assert (reading.results[0].value_text, name) == ("8.7", "gemini")
    assert gemini.models_called() == ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]
    for call in gemini.calls:
        cfg = call["config"]
        assert cfg.system_instruction == prompts.EXTRACTION_SYSTEM
        assert cfg.response_mime_type == "application/json"
        assert cfg.response_json_schema == ExtractedPanel.model_json_schema()
        assert cfg.thinking_config.thinking_level == types.ThinkingLevel.LOW  # default for speed
        assert call["contents"][0].inline_data.mime_type == "image/png"
        assert call["contents"][0].inline_data.data == IMG[0][0]
        assert isinstance(call["contents"][-1], str) and "Transcribe" in call["contents"][-1]


def test_pdf_is_sent_inline(gemini):
    run(llm.extract_primary([(b"%PDF-1.7 fake", "application/pdf")]))
    contents = gemini.calls[0]["contents"]
    assert contents[0].inline_data.mime_type == "application/pdf"
    assert "PDF" in contents[-1]


def test_thinking_level_env(gemini, monkeypatch):
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", "high")
    run(llm.extract_primary(IMG))
    assert gemini.calls[0]["config"].thinking_config.thinking_level == types.ThinkingLevel.HIGH
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", "default")  # model's own default: no thinking config
    run(llm.extract_primary(IMG))  # different level -> not served from the cache
    assert gemini.calls[1]["config"].thinking_config is None
    monkeypatch.setenv("GEMINI_THINKING_LEVEL", "turbo")  # invalid -> low
    run(llm.extract_primary(IMG))
    assert gemini.calls[2]["config"].thinking_config.thinking_level == types.ThinkingLevel.LOW


def test_extraction_runs_concurrently_through_the_api(gemini):
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, format="PNG")
    r = TestClient(main.app).post("/api/extract", files=[("files", ("a.png", buf.getvalue(), "image/png"))])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["verifier"] == "gemini"
    assert body["results"][0]["verify"] == {"status": "mismatch", "verifier_value": "8.7"}
    assert sorted(gemini.models_called()) == ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"]


# ---------------------------------------------------------------- cache


def test_extraction_cache_by_file_bytes_and_model(gemini, monkeypatch):
    a = run(llm.extract_primary(IMG))
    b = run(llm.extract_primary([(b"\x89PNG fake", "image/png")]))  # same bytes -> cache hit
    assert gemini.models_called() == ["gemini-3.5-flash-lite"]
    assert a == b and a is not b  # copies, so callers can't corrupt the cache
    run(llm.extract_verifier(IMG))  # verifier is cached separately
    run(llm.extract_primary([(b"\x89PNG other", "image/png")]))  # different bytes -> new call
    monkeypatch.setenv("GEMINI_PRIMARY_MODEL", "gemini-3.6-flash")
    gemini.default["gemini-3.6-flash"] = response(json.dumps(EXTRACTED))
    run(llm.extract_primary(IMG))  # different model id -> new call
    assert gemini.models_called() == ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash-lite",
                                      "gemini-3.6-flash"]


def test_explain_cache_by_request(gemini):
    gemini.default[llm.DEFAULT_GEMINI_PRIMARY] = response(json.dumps(EXPLAINED))
    out1 = run(llm.explain("panel A"))
    out2 = run(llm.explain("panel A"))
    run(llm.explain("panel B"))
    assert isinstance(out1, ExplainLLM) and out1 == out2
    assert len(gemini.calls) == 2
    cfg = gemini.calls[0]["config"]
    assert cfg.system_instruction == prompts.EXPLAIN_SYSTEM
    assert cfg.response_json_schema == ExplainLLM.model_json_schema()
    assert gemini.calls[0]["contents"] == "panel A"


def test_failures_are_not_cached(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [response("not json")]
    with pytest.raises(llm.LLMError):
        run(llm.extract_primary(IMG))
    assert run(llm.extract_primary(IMG)).lab_name == "Demo"
    assert len(gemini.calls) == 2


def test_cache_is_bounded_lru_with_ttl(monkeypatch):
    monkeypatch.setenv("LLM_CACHE_SIZE", "2")
    cache = llm.AnswerCache()
    panels = [ExtractedPanel(lab_name=str(i)) for i in range(3)]
    cache.put("a", panels[0])
    cache.put("b", panels[1])
    assert cache.get("a").lab_name == "0"  # touch "a" so "b" is the oldest
    cache.put("c", panels[2])
    assert len(cache) == 2 and cache.get("b") is None and cache.get("a") is not None
    monkeypatch.setenv("LLM_CACHE_TTL_SECONDS", "0")
    import time

    time.sleep(0.01)
    assert cache.get("a") is None
    monkeypatch.setenv("LLM_CACHE_SIZE", "0")
    cache.put("d", panels[0])
    assert cache.get("d") is None


def test_default_cache_size_is_100():
    assert llm.AnswerCache.max_size() == 100


def test_client_timeout(monkeypatch):
    assert llm._gemini_timeout_ms() == 90_000
    monkeypatch.setenv("GEMINI_TIMEOUT_SECONDS", "30")
    assert llm._gemini_timeout_ms() == 30_000


def test_timeout_falls_through_to_503(gemini):
    import httpx2

    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [httpx2.ReadTimeout("slow")]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == ("upstream_unavailable", 503)


# ---------------------------------------------------------------- retries and errors


def test_one_retry_on_429_then_success(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error()]
    out = run(llm.extract_primary(IMG))
    assert out.lab_name == "Demo"
    assert len(gemini.calls) == 2


def test_one_retry_on_503_then_success(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503)]
    assert run(llm.extract_primary(IMG)).lab_name == "Demo"
    assert len(gemini.calls) == 2


def test_429_twice_is_rate_limited(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(), quota_error()]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == ("rate_limited", 429)
    assert "secret" not in e.value.message
    assert len(gemini.calls) == 2  # exactly one retry


def test_daily_quota_is_not_retried(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(per_day=True)]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == ("rate_limited", 429)
    assert "midnight" in e.value.message
    assert len(gemini.calls) == 1


def test_long_retry_delay_is_not_waited(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(retry_delay="45s")]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert e.value.code == "rate_limited" and len(gemini.calls) == 1


def test_short_retry_delay_is_honoured(gemini, monkeypatch):
    waits = []

    async def fake_sleep(s):
        waits.append(s)

    monkeypatch.setattr(llm.asyncio, "sleep", fake_sleep)
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(retry_delay="3s")]
    run(llm.extract_primary(IMG))
    assert waits == [3.0]


def test_503_twice_is_unavailable(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503), server_error(503)]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == ("upstream_unavailable", 503)


@pytest.mark.parametrize("code,http_code", [(400, "upstream_error"), (403, "upstream_error"), (404, "upstream_error")])
def test_client_errors_are_not_retried(gemini, code, http_code):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [errors.ClientError(code, {"error": {"code": code, "message": "x"}})]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == (http_code, 502)
    assert len(gemini.calls) == 1


def test_connection_error_is_503(gemini):
    import httpx2

    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [httpx2.ConnectError("no route")]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert (e.value.code, e.value.status) == ("upstream_unavailable", 503)


@pytest.mark.parametrize(
    "resp,code",
    [
        (response(None, finish="SAFETY"), "refused"),
        (response("{}", finish="PROHIBITED_CONTENT"), "refused"),
        (response(None, block=types.BlockedReason.SAFETY), "refused"),
        (response('{"lab_name": "De', finish="MAX_TOKENS"), "incomplete"),
        (response(None), "bad_output"),
        (response("not json"), "bad_output"),
    ],
)
def test_bad_answers_are_clean_errors(gemini, resp, code):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [resp]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert e.value.code == code


def test_api_maps_gemini_quota_to_429(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(), quota_error()]
    from backend.tests.test_api import panel_json

    r = TestClient(main.app).post("/api/explain", json={"panel": panel_json(), "language": "en"})
    assert r.status_code == 429
    assert r.json() == {"error": "rate_limited", "message": llm.RATE_LIMITED_MESSAGE}


def test_verifier_quota_error_does_not_fail_extract(gemini):
    import io

    from PIL import Image

    gemini.script[llm.DEFAULT_GEMINI_VERIFIER] = [quota_error(per_day=True)]
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, format="PNG")
    r = TestClient(main.app).post("/api/extract", files=[("files", ("a.png", buf.getvalue(), "image/png"))])
    assert r.status_code == 200
    assert r.json()["verifier"] == "none"
    assert any("not double-checked" in w for w in r.json()["warnings"])


# ---------------------------------------------------------------- chat streaming


def chunk(text, finish=None):
    cand = types.Candidate(content=types.Content(role="model", parts=[types.Part(text=text)]),
                           finish_reason=types.FinishReason(finish) if finish else None)
    return types.GenerateContentResponse(candidates=[cand])


MSGS = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"},
        {"role": "user", "content": "what is ferritin?"}]


def test_chat_stream_yields_text_and_maps_roles(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [[chunk("Fer"), chunk("ritin"), chunk("", finish="STOP")]]
    parts = collect(llm.chat_stream("sys", MSGS))
    assert "".join(parts) == "Ferritin"
    call = gemini.calls[0]
    assert call["stream"] and call["model"] == "gemini-3.5-flash-lite"
    assert call["config"].system_instruction == "sys"
    assert call["config"].response_mime_type is None
    assert [c.role for c in call["contents"]] == ["user", "model", "user"]
    assert call["contents"][2].parts[0].text == "what is ferritin?"


def test_chat_stream_retries_429_before_first_chunk(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [[quota_error()], [chunk("ok", finish="STOP")]]
    assert collect(llm.chat_stream("sys", MSGS[:1])) == ["ok"]
    assert len(gemini.calls) == 2


def test_chat_stream_rate_limit_after_retry(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(), quota_error()]
    with pytest.raises(llm.LLMError) as e:
        collect(llm.chat_stream("sys", MSGS[:1]))
    assert (e.value.code, e.value.status) == ("rate_limited", 429)


def test_chat_stream_safety_stop_mid_stream(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [[chunk("partial "), chunk("", finish="SAFETY")]]
    seen = []
    with pytest.raises(llm.LLMError) as e:
        collect_into(llm.chat_stream("sys", MSGS[:1]), seen)
    assert e.value.code == "refused" and seen == ["partial "]


def test_chat_stream_error_mid_stream_is_translated(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [[chunk("a"), server_error(500)]]
    with pytest.raises(llm.LLMError) as e:
        collect(llm.chat_stream("sys", MSGS[:1]))
    assert e.value.code == "upstream_unavailable"


def test_chat_sse_end_to_end(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [[chunk("Hel"), chunk("lo", finish="STOP")]]
    r = TestClient(main.app).post("/api/chat", json={"messages": [{"role": "user", "content": "hi"}]})
    events = [json.loads(b[6:]) for b in r.text.split("\n\n") if b.strip()]
    assert events == [{"delta": "Hel"}, {"delta": "lo"}, {"done": True}]


def collect_into(agen, seen):
    async def go():
        async for x in agen:
            seen.append(x)

    asyncio.run(go())


# ---------------------------------------------------------------- fallback model

FALLBACK = "gemini-4-hydrogen"


@pytest.fixture
def with_fallback(gemini, monkeypatch):
    monkeypatch.delenv("GEMINI_FALLBACK_MODEL")  # default fallback model
    gemini.default[FALLBACK] = response(json.dumps(EXTRACTED, ensure_ascii=False))
    return gemini


def test_fallback_model_config(monkeypatch):
    assert llm.gemini_fallback_model() == FALLBACK
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "off")
    assert llm.gemini_fallback_model() is None
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-3.6-flash")
    assert llm.gemini_fallback_model() == "gemini-3.6-flash"


def test_extract_falls_back_when_primary_stays_overloaded(with_fallback):
    with_fallback.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503), server_error(503)]
    out = run(llm.extract_primary(IMG))
    assert with_fallback.models_called() == ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite", FALLBACK]
    assert out.results[0].value_text == "8,2"
    assert any(FALLBACK in w and "backup" in w for w in out.warnings)
    # cached under the requested model: a repeat run costs no quota
    assert run(llm.extract_primary(IMG)).warnings == out.warnings
    assert len(with_fallback.calls) == 3


def test_daily_quota_falls_back_without_retry(with_fallback):
    with_fallback.default[FALLBACK] = response(json.dumps(EXPLAINED))
    with_fallback.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(per_day=True)]
    out = run(llm.explain("x"))
    assert out.summary == "s"
    assert with_fallback.models_called() == ["gemini-3.5-flash-lite", FALLBACK]


def test_no_fallback_for_other_errors(with_fallback):
    with_fallback.script[llm.DEFAULT_GEMINI_PRIMARY] = [response("not json")]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert e.value.code == "bad_output" and with_fallback.models_called() == ["gemini-3.5-flash-lite"]


def test_fallback_never_equals_the_verifier(with_fallback, monkeypatch):
    monkeypatch.setenv("GEMINI_VERIFIER_MODEL", FALLBACK)
    with_fallback.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503), server_error(503)]
    with pytest.raises(llm.LLMError) as e:
        run(llm.extract_primary(IMG))
    assert e.value.code == "upstream_unavailable"
    assert FALLBACK not in with_fallback.models_called()


def test_verifier_does_not_fall_back(with_fallback):
    with_fallback.script[llm.DEFAULT_GEMINI_VERIFIER] = [server_error(503), server_error(503)]
    with pytest.raises(llm.LLMError):
        run(llm.extract_verifier(IMG))
    assert FALLBACK not in with_fallback.models_called()


def test_chat_falls_back(with_fallback):
    with_fallback.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503), server_error(503)]
    with_fallback.script[FALLBACK] = [[chunk("ok", finish="STOP")]]
    assert collect(llm.chat_stream("sys", MSGS[:1])) == ["ok"]
    assert with_fallback.models_called() == ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite", FALLBACK]
