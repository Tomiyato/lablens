"""Pydantic models.

Two groups:

* the backend <-> frontend contract (SPEC.md "API contract"), and
* the structured-output shapes the LLMs must return (``Extracted*``,
  ``ExplainLLM``). Those are deliberately simple (no numeric constraints) so
  they work as JSON schemas for both Claude structured outputs and Gemini.
"""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from .units import ANALYTES

Flag = Literal["low", "high", "normal", "unknown"]
VerifyStatus = Literal["agree", "mismatch", "missing_in_verifier", "unverified"]
VerifierName = Literal["gemini", "claude", "none"]
Language = Literal["en", "ru", "kk"]
Level = Literal["simple", "detailed"]

# --------------------------------------------------------------------------
# Contract: Panel
# --------------------------------------------------------------------------


class Verify(BaseModel):
    status: VerifyStatus = "unverified"
    verifier_value: Optional[str] = None


class Result(BaseModel):
    id: str
    name: str
    key: Optional[str] = None
    display_name_en: Optional[str] = None
    value: Optional[float] = None
    value_text: str = ""
    unit: Optional[str] = None
    ref_low: Optional[float] = None
    ref_high: Optional[float] = None
    ref_text: Optional[str] = None
    flag: Flag = "unknown"
    std_value: Optional[float] = None
    std_unit: Optional[str] = None
    verify: Verify = Field(default_factory=Verify)


class Panel(BaseModel):
    lab_name: Optional[str] = None
    collected_date: Optional[str] = None
    source_language: Optional[str] = None
    results: list[Result] = Field(default_factory=list, max_length=300)
    warnings: list[str] = Field(default_factory=list)
    verifier: VerifierName = "none"


# --------------------------------------------------------------------------
# Contract: explain
# --------------------------------------------------------------------------


class Profile(BaseModel):
    sex: Optional[Literal["female", "male"]] = None
    age: Optional[int] = Field(default=None, ge=0, le=130)
    pregnant: bool = False
    notes: Optional[str] = Field(default=None, max_length=2000)


class ExplainRequest(BaseModel):
    panel: Panel
    history: list[Panel] = Field(default_factory=list)
    profile: Profile = Field(default_factory=Profile)
    language: Language = "en"
    level: Level = "simple"


class ExplainItem(BaseModel):
    id: str
    plain: str
    status: Flag


class Pattern(BaseModel):
    title: str
    result_ids: list[str]
    explanation: str
    questions_for_doctor: list[str]


class RedFlag(BaseModel):
    result_id: str
    level: Literal["urgent", "soon"]
    message: str
    source: Literal["rule", "ai"]


class Change(BaseModel):
    key: str
    direction: Literal["up", "down", "stable"]
    text: str


class ExplainResponse(BaseModel):
    summary: str
    items: list[ExplainItem]
    patterns: list[Pattern]
    red_flags: list[RedFlag]
    changes: list[Change]
    doctor_questions: list[str]
    disclaimer: str


# --------------------------------------------------------------------------
# Contract: chat
# --------------------------------------------------------------------------


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=60)
    panels: list[Panel] = Field(default_factory=list)
    profile: Profile = Field(default_factory=Profile)
    language: Language = "en"


# --------------------------------------------------------------------------
# LLM structured outputs
# --------------------------------------------------------------------------

AnalyteKey = Literal[tuple(sorted(ANALYTES))]  # type: ignore[valid-type]


class ExtractedRow(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(description="Test name exactly as printed, original language and script.")
    display_name_en: Optional[str] = Field(default=None, description="Standard English name of the test.")
    analyte_key: Optional[AnalyteKey] = Field(  # type: ignore[valid-type]
        default=None, description="Only when the row is unambiguously this analyte in blood/serum; else null."
    )
    value_text: str = Field(description="Result exactly as printed, character for character.")
    unit: Optional[str] = Field(default=None, description="Unit exactly as printed; null if none printed.")
    ref_text: Optional[str] = Field(default=None, description="The lab's printed reference range; null if none.")
    ref_low: Optional[float] = Field(default=None, description="Lower bound only if printed in ref_text.")
    ref_high: Optional[float] = Field(default=None, description="Upper bound only if printed in ref_text.")
    printed_flag: Optional[Literal["low", "high", "normal"]] = Field(
        default=None, description="Only if the form itself marks the value (H/L, arrows, asterisk)."
    )


class ExtractedPanel(BaseModel):
    model_config = ConfigDict(extra="ignore")

    lab_name: Optional[str] = None
    collected_date: Optional[str] = Field(default=None, description="YYYY-MM-DD if a date is printed; else null.")
    source_language: Optional[str] = Field(default=None, description="ISO 639-1 code of the form's language.")
    results: list[ExtractedRow] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class ExplainItemLLM(BaseModel):
    id: str
    plain: str


class PatternLLM(BaseModel):
    title: str
    result_ids: list[str]
    explanation: str
    questions_for_doctor: list[str]


class RedFlagLLM(BaseModel):
    result_id: str
    level: Literal["urgent", "soon"]
    message: str


class ChangeLLM(BaseModel):
    key: str
    text: str


class ExplainLLM(BaseModel):
    summary: str
    items: list[ExplainItemLLM]
    patterns: list[PatternLLM]
    red_flags: list[RedFlagLLM]
    changes: list[ChangeLLM]
    doctor_questions: list[str]


# --------------------------------------------------------------------------
# Voice questions (POST /api/transcribe)
# --------------------------------------------------------------------------


class TranscriptLLM(BaseModel):
    """Structured output of the transcription call."""

    has_speech: bool
    text: str


class TranscribeResponse(BaseModel):
    text: str
