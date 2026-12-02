import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Every variable that changes provider/model choice. backend.main loads .env at
# import time, so tests clear them all to stay independent of a local .env.
CONFIG_VARS = (
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "PRIMARY_PROVIDER",
    "GEMINI_PRIMARY_MODEL",
    "GEMINI_VERIFIER_MODEL",
    "GEMINI_FALLBACK_MODEL",
    "GEMINI_THINKING_LEVEL",
    "GEMINI_RETRY_DELAY_SECONDS",
    "GEMINI_TIMEOUT_SECONDS",
    "LLM_CACHE_SIZE",
    "LLM_CACHE_TTL_SECONDS",
    "CLAUDE_MODEL",
    "CLAUDE_VERIFIER_MODEL",
    "CLAUDE_REFUSAL_FALLBACK",
    "EXTRACT_EFFORT",
    "VERIFIER_EFFORT",
    "EXPLAIN_EFFORT",
    "CHAT_EFFORT",
)


@pytest.fixture(autouse=True)
def no_api_keys(monkeypatch):
    """Tests never touch real APIs: start every test with no keys set and an empty answer cache."""
    for name in CONFIG_VARS:
        monkeypatch.delenv(name, raising=False)
    from backend import llm

    llm.CACHE.clear()
    yield
    llm.CACHE.clear()
