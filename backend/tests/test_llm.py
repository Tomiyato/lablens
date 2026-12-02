"""Claude path (optional provider): exercise the real SDK request-building code
with a mocked HTTP transport.

With only ANTHROPIC_API_KEY set (no Gemini key) Claude is the primary provider.

No network and no real keys: the Anthropic client talks to an in-process
MockTransport that records the request and returns canned API responses.
This checks that our kwargs (structured output, effort, beta fallback,
streaming) are accepted by the installed SDK and produce the expected wire
format.
"""

import asyncio
import json

import anthropic
import httpx2
import pytest

from backend import llm, prompts
from backend.schemas import ExplainLLM, ExtractedPanel


def message_json(text: str, stop_reason: str = "end_turn", model: str = "claude-opus-5-5") -> dict:
    return {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [{"type": "text", "text": text}],
        "stop_reason": stop_reason,
        "stop_sequence": None,
        "usage": {"input_tokens": 10, "output_tokens": 10},
    }


@pytest.fixture
def fake_anthropic(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    state = {"requests": [], "responder": None}

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        state["requests"].append({"url": str(request.url), "headers": dict(request.headers), "body": body})
        return state["responder"](body)

    client = anthropic.AsyncAnthropic(
        api_key="test-key",
        max_retries=0,
        http_client=anthropic.DefaultAsyncHttpxClient(transport=httpx2.MockTransport(handler)),
    )
    monkeypatch.setattr(llm, "_anthropic_client", lambda: client)
    return state


EXTRACTED = {
    "lab_name": "Demo",
    "collected_date": "2026-11-20",
    "source_language": "ru",
    "results": [{"name": "Ферритин", "display_name_en": "Ferritin", "analyte_key": "ferritin",
                 "value_text": "8,2", "unit": "нг/мл", "ref_text": "10–120", "ref_low": 10, "ref_high": 120,
                 "printed_flag": "low"}],
    "warnings": [],
}


def test_extract_primary_request_shape(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(
        200, json=message_json(json.dumps(EXTRACTED, ensure_ascii=False)))
    out = asyncio.run(llm.extract_primary([(b"\x89PNG fake", "image/png")]))
    assert isinstance(out, ExtractedPanel)
    assert out.results[0].value_text == "8,2"

    req = fake_anthropic["requests"][0]
    body = req["body"]
    assert body["model"] == "claude-opus-5-5"
    assert body["max_tokens"] == 16000
    assert body["output_config"]["effort"] == "medium"
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert "results" in json.dumps(body["output_config"]["format"]["schema"])
    assert body["system"] == prompts.EXTRACTION_SYSTEM
    # refusal fallback on by default (beta namespace + header)
    assert body["fallbacks"] == "default"
    assert llm.FALLBACK_BETA in req["headers"].get("anthropic-beta", "")
    # no forbidden parameters for this model
    assert "thinking" not in body and "temperature" not in body and "tool_choice" not in body
    content = body["messages"][0]["content"]
    assert content[0]["type"] == "image" and content[0]["source"]["media_type"] == "image/png"
    assert content[-1]["type"] == "text"


def test_extract_pdf_uses_document_block_and_no_fallback_when_disabled(fake_anthropic, monkeypatch):
    monkeypatch.setenv("CLAUDE_REFUSAL_FALLBACK", "0")
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=message_json(json.dumps(EXTRACTED)))
    asyncio.run(llm.extract_primary([(b"%PDF-1.7 fake", "application/pdf")]))
    req = fake_anthropic["requests"][0]
    assert req["body"]["messages"][0]["content"][0]["type"] == "document"
    assert "fallbacks" not in req["body"]
    assert "server-side-fallback" not in req["headers"].get("anthropic-beta", "")


def test_claude_verifier_uses_sonnet(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=message_json(json.dumps(EXTRACTED)))
    reading, name = asyncio.run(llm.extract_verifier([(b"img", "image/jpeg")]))
    assert name == "claude"
    assert reading.results[0].name == "Ферритин"
    assert fake_anthropic["requests"][0]["body"]["model"] == "claude-sonnet-5-5"


def test_refusal_is_clean_error(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=message_json("", stop_reason="refusal"))
    with pytest.raises(llm.LLMError) as e:
        asyncio.run(llm.extract_primary([(b"img", "image/png")]))
    assert e.value.code == "refused" and e.value.status == 422


@pytest.mark.parametrize(
    "status,code,http",
    [(429, "rate_limited", 429), (500, "upstream_error", 502), (400, "upstream_error", 502)],
)
def test_api_errors_are_translated(fake_anthropic, status, code, http):
    fake_anthropic["responder"] = lambda body: httpx2.Response(
        status, json={"type": "error", "error": {"type": "x", "message": "secret details"}})
    with pytest.raises(llm.LLMError) as e:
        asyncio.run(llm.explain("hello"))
    assert (e.value.code, e.value.status) == (code, http)
    assert "secret" not in e.value.message


def test_connection_error_is_translated(fake_anthropic):
    def boom(body):
        raise httpx2.ConnectError("no route")

    fake_anthropic["responder"] = boom
    with pytest.raises(llm.LLMError) as e:
        asyncio.run(llm.explain("hello"))
    assert (e.value.code, e.value.status) == ("upstream_unavailable", 503)


def test_explain_parses(fake_anthropic):
    payload = {"summary": "s", "items": [{"id": "r1", "plain": "p"}], "patterns": [], "red_flags": [],
               "changes": [], "doctor_questions": ["q"]}
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=message_json(json.dumps(payload)))
    out = asyncio.run(llm.explain("data"))
    assert isinstance(out, ExplainLLM) and out.items[0].plain == "p"
    assert fake_anthropic["requests"][0]["body"]["system"] == prompts.EXPLAIN_SYSTEM


def sse_body(texts, stop_reason="end_turn") -> bytes:
    events = [
        ("message_start", {"type": "message_start", "message": {**message_json(""), "content": [],
                                                                "stop_reason": None}}),
        ("content_block_start", {"type": "content_block_start", "index": 0,
                                 "content_block": {"type": "text", "text": ""}}),
    ]
    for t in texts:
        events.append(("content_block_delta", {"type": "content_block_delta", "index": 0,
                                               "delta": {"type": "text_delta", "text": t}}))
    events += [
        ("content_block_stop", {"type": "content_block_stop", "index": 0}),
        ("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": None},
                           "usage": {"output_tokens": 5}}),
        ("message_stop", {"type": "message_stop"}),
    ]
    return "".join(f"event: {e}\ndata: {json.dumps(d)}\n\n" for e, d in events).encode()


def collect(agen):
    async def run():
        return [x async for x in agen]

    return asyncio.run(run())


def test_chat_stream_yields_text(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(
        200, content=sse_body(["Hel", "lo"]), headers={"content-type": "text/event-stream"})
    parts = collect(llm.chat_stream("sys", [{"role": "user", "content": "hi"}]))
    assert "".join(parts) == "Hello"
    body = fake_anthropic["requests"][0]["body"]
    assert body["stream"] is True and body["system"] == "sys"


def test_chat_stream_refusal_raises(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(
        200, content=sse_body(["x"], stop_reason="refusal"), headers={"content-type": "text/event-stream"})
    with pytest.raises(llm.LLMError) as e:
        collect(llm.chat_stream("sys", [{"role": "user", "content": "hi"}]))
    assert e.value.code == "refused"


def test_gemini_verifier_call_shape(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test")
    seen = {}

    class FakeModels:
        async def generate_content(self, *, model, contents, config):
            seen.update(model=model, contents=contents, config=config)

            class R:
                text = json.dumps(EXTRACTED)

            return R()

    class FakeClient:
        class aio:  # noqa: N801
            models = FakeModels()

    monkeypatch.setattr(llm, "_gemini_client", lambda: FakeClient())
    reading, name = asyncio.run(llm.extract_verifier([(b"img", "image/png")]))
    assert name == "gemini"
    assert reading.results[0].value_text == "8,2"
    assert seen["model"] == "gemini-3.5-flash-lite"
    cfg = seen["config"]
    assert cfg.response_mime_type == "application/json"
    assert cfg.response_json_schema["type"] == "object"
    assert cfg.system_instruction == prompts.EXTRACTION_SYSTEM
    assert seen["contents"][0].inline_data.mime_type == "image/png"


def test_gemini_models_configurable(monkeypatch):
    assert llm.gemini_primary_model() == llm.DEFAULT_GEMINI_PRIMARY == "gemini-4-hydrogen"
    assert llm.gemini_verifier_model() == llm.DEFAULT_GEMINI_VERIFIER == "gemini-3.5-flash-lite"
    assert llm.gemini_fallback_model() == llm.DEFAULT_GEMINI_FALLBACK == "gemini-3.1-flash-lite"
    monkeypatch.setenv("GEMINI_PRIMARY_MODEL", "gemini-3.6-flash")
    monkeypatch.setenv("GEMINI_VERIFIER_MODEL", "gemini-3.8-flash")
    assert llm.gemini_primary_model() == "gemini-3.6-flash"
    assert llm.gemini_verifier_model() == "gemini-3.8-flash"


def test_truncated_answer_is_clean_error(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(
        200, json=message_json('{"lab_name": "De', stop_reason="max_tokens"))
    with pytest.raises(llm.LLMError) as e:
        asyncio.run(llm.extract_primary([(b"img", "image/png")]))
    assert e.value.code == "incomplete"


def test_invalid_json_is_clean_error(fake_anthropic):
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=message_json("not json"))
    with pytest.raises(llm.LLMError) as e:
        asyncio.run(llm.explain("x"))
    assert (e.value.code, e.value.status) == ("bad_output", 502)


def test_last_valid_text_block_wins(fake_anthropic):
    # e.g. a declined partial answer followed by the fallback model's answer
    msg = message_json("")
    msg["content"] = [{"type": "text", "text": '{"partial'}, {"type": "text", "text": json.dumps(EXTRACTED)}]
    fake_anthropic["responder"] = lambda body: httpx2.Response(200, json=msg)
    out = asyncio.run(llm.extract_primary([(b"img", "image/png")]))
    assert out.lab_name == "Demo"


def test_effort_env_is_validated(monkeypatch):
    monkeypatch.setenv("EXPLAIN_EFFORT", "turbo")
    assert llm._effort("EXPLAIN_EFFORT", "medium") == "medium"
    monkeypatch.setenv("EXPLAIN_EFFORT", "high")
    assert llm._effort("EXPLAIN_EFFORT", "medium") == "high"
