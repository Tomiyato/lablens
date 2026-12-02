"""POST /api/transcribe (voice questions) with the LLM mocked: no keys, no network.

Two layers are exercised: the route with ``llm.transcribe`` replaced, and the
real ``llm.transcribe`` against the fake google-genai client from
``test_gemini`` (so the audio part, prompt, schema, retry and error mapping are
the SDK's real types).
"""

import json
import logging

import pytest
from fastapi.testclient import TestClient
from google.genai import types

from backend import llm, main, prompts
from backend.schemas import TranscriptLLM
from backend.tests.test_gemini import FakeGemini, quota_error, response, server_error

client = TestClient(main.app)

WEBM = b"\x1a\x45\xdf\xa3" + b"\x9f\x42\x86\x81\x01" + b"\x00" * 200  # EBML header, as MediaRecorder writes
OGG = b"OggS\x00\x02" + b"\x00" * 200
WAV = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 200
M4A = b"\x00\x00\x00\x1cftypM4A \x00\x00\x00\x00" + b"\x00" * 200
TRANSCRIPT = "Что значит низкий ферритин 8,2?"


def post(data=WEBM, language="ru", filename="voice.webm", content_type="audio/webm"):
    form = {"language": language} if language is not None else {}
    return client.post("/api/transcribe", files={"audio": (filename, data, content_type)}, data=form)


@pytest.fixture
def mock_transcribe(monkeypatch):
    """Gemini key set, llm.transcribe replaced; records the call."""
    monkeypatch.setenv("GEMINI_API_KEY", "test")
    seen = {}

    async def fake(audio, mime_type, language):
        seen.update(audio=audio, mime_type=mime_type, language=language)
        return TRANSCRIPT

    monkeypatch.setattr(llm, "transcribe", fake)
    return seen


@pytest.fixture
def gemini(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test")
    monkeypatch.setenv("GEMINI_RETRY_DELAY_SECONDS", "0")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "none")
    fake = FakeGemini()
    fake.default = {
        llm.DEFAULT_GEMINI_PRIMARY: response(json.dumps({"has_speech": True, "text": TRANSCRIPT}, ensure_ascii=False))
    }
    monkeypatch.setattr(llm, "_gemini_client", lambda: fake)
    return fake


# ---------------------------------------------------------------- success


def test_success_returns_text(mock_transcribe):
    r = post()
    assert r.status_code == 200, r.text
    assert r.json() == {"text": TRANSCRIPT}
    assert mock_transcribe == {"audio": WEBM, "mime_type": "audio/webm", "language": "ru"}


@pytest.mark.parametrize(
    "data,mime",
    [(WEBM, "audio/webm"), (OGG, "audio/ogg"), (WAV, "audio/wav"), (M4A, "audio/m4a"),
     (b"ID3\x04\x00" + b"\x00" * 50, "audio/mp3"), (b"fLaC" + b"\x00" * 50, "audio/flac")],
)
def test_container_detected_from_bytes_not_from_client(mock_transcribe, data, mime):
    r = post(data=data, filename="x.bin", content_type="application/octet-stream")
    assert r.status_code == 200
    assert mock_transcribe["mime_type"] == mime


def test_language_defaults_to_english(mock_transcribe):
    assert post(language=None).status_code == 200
    assert mock_transcribe["language"] == "en"


def test_success_through_gemini_layer(gemini):
    r = post(language="kk")
    assert r.status_code == 200, r.text
    assert r.json() == {"text": TRANSCRIPT}
    call = gemini.calls[0]
    assert call["model"] == llm.DEFAULT_GEMINI_PRIMARY
    audio_part, prompt = call["contents"]
    assert audio_part.inline_data.mime_type == "audio/webm" and audio_part.inline_data.data == WEBM
    assert "Kazakh" in prompt and "verbatim" in prompt
    cfg = call["config"]
    assert cfg.system_instruction == prompts.TRANSCRIBE_SYSTEM
    assert cfg.response_json_schema == TranscriptLLM.model_json_schema()
    assert cfg.thinking_config.thinking_level == types.ThinkingLevel.LOW


def test_claude_primary_still_transcribes_with_gemini(gemini, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    monkeypatch.setenv("PRIMARY_PROVIDER", "claude")
    assert client.get("/api/health").json()["transcribe"] is True
    r = post()
    assert r.status_code == 200 and r.json() == {"text": TRANSCRIPT}
    assert gemini.models_called() == [llm.DEFAULT_GEMINI_PRIMARY]


def test_audio_is_never_cached(gemini):
    assert post().status_code == 200
    assert post().status_code == 200
    assert len(gemini.calls) == 2
    assert len(llm.CACHE) == 0


def test_no_speech_is_422(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [response(json.dumps({"has_speech": False, "text": ""}))]
    r = post()
    assert r.status_code == 422
    assert r.json()["error"] == "no_speech"


def test_audio_and_transcript_are_not_logged(gemini, caplog):
    caplog.set_level(logging.DEBUG)
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503)]  # forces a retry log line too
    assert post().status_code == 200
    logged = "\n".join(r.getMessage() for r in caplog.records)
    assert "ферритин" not in logged.lower()
    assert "\\x1a" not in logged and "OggS" not in logged


# ---------------------------------------------------------------- validation


@pytest.mark.parametrize("data", [b"hello, this is text", b"\x89PNG\r\n\x1a\n" + b"\x00" * 50, b"%PDF-1.7 fake"])
def test_wrong_type_is_415(mock_transcribe, data):
    r = post(data=data, filename="voice.webm", content_type="audio/webm")  # claimed type is ignored
    assert r.status_code == 415
    assert r.json()["error"] == "unsupported_type"
    assert mock_transcribe == {}  # the model is never called


def test_too_large_is_413(mock_transcribe):
    big = WEBM + b"\x00" * (main.MAX_AUDIO_BYTES + 1 - len(WEBM))
    r = post(data=big)
    assert r.status_code == 413
    assert r.json()["error"] == "file_too_large"
    assert mock_transcribe == {}


def test_exactly_max_size_is_accepted(mock_transcribe):
    data = WEBM + b"\x00" * (main.MAX_AUDIO_BYTES - len(WEBM))
    assert post(data=data).status_code == 200


def test_empty_file_is_400(mock_transcribe):
    r = post(data=b"")
    assert r.status_code == 400
    assert r.json()["error"] == "empty_file"


def test_bad_language_is_422(mock_transcribe):
    r = post(language="fr")
    assert r.status_code == 422
    assert r.json()["error"] == "invalid_request"


def test_missing_audio_is_422(mock_transcribe):
    r = client.post("/api/transcribe", data={"language": "en"})
    assert r.status_code == 422
    assert r.json()["error"] == "invalid_request"


# ---------------------------------------------------------------- errors


def test_rate_limit_after_retry_is_429(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(), quota_error()]
    r = post()
    assert r.status_code == 429
    assert r.json() == {"error": "rate_limited", "message": llm.RATE_LIMITED_MESSAGE}
    assert len(gemini.calls) == 2  # exactly one retry


def test_rate_limit_retry_then_success(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error()]
    assert post().status_code == 200
    assert len(gemini.calls) == 2


def test_daily_quota_is_429_without_retry(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [quota_error(per_day=True)]
    r = post()
    assert r.status_code == 429 and "midnight" in r.json()["message"]
    assert len(gemini.calls) == 1


def test_rate_limit_from_mocked_llm(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test")

    async def fake(audio, mime_type, language):
        raise llm.LLMError("rate_limited", "busy", 429)

    monkeypatch.setattr(llm, "transcribe", fake)
    r = post()
    assert r.status_code == 429
    assert r.json() == {"error": "rate_limited", "message": "busy"}


def test_overload_falls_back_once(gemini, monkeypatch):
    monkeypatch.delenv("GEMINI_FALLBACK_MODEL")
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [server_error(503), server_error(503)]
    gemini.default[llm.DEFAULT_GEMINI_FALLBACK] = response(json.dumps({"has_speech": True, "text": "ok"}))
    r = post()
    assert r.status_code == 200 and r.json() == {"text": "ok"}
    assert gemini.models_called() == [llm.DEFAULT_GEMINI_PRIMARY, llm.DEFAULT_GEMINI_PRIMARY,
                                      llm.DEFAULT_GEMINI_FALLBACK]


def test_safety_block_is_refused(gemini):
    gemini.script[llm.DEFAULT_GEMINI_PRIMARY] = [response(None, finish="SAFETY")]
    r = post()
    assert r.status_code == 422 and r.json()["error"] == "refused"


def test_not_configured_without_any_key():
    r = post()
    assert r.status_code == 503
    assert r.json()["error"] == "not_configured"
    assert client.get("/api/health").json()["transcribe"] is False


def test_not_configured_with_claude_only(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test")
    monkeypatch.setenv("PRIMARY_PROVIDER", "claude")
    r = post()
    assert r.status_code == 503
    assert r.json()["error"] == "not_configured"
    assert client.get("/api/health").json()["transcribe"] is False


def test_not_configured_is_checked_before_the_upload():
    r = post(data=b"not audio at all")
    assert r.status_code == 503 and r.json()["error"] == "not_configured"
