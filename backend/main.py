"""LabLens API (FastAPI).

Routes (see SPEC.md "API contract"):
    GET  /api/health
    POST /api/extract      multipart files -> Panel
    POST /api/explain      Panel + history + profile -> explanation
    POST /api/chat         -> text/event-stream
    POST /api/transcribe   multipart audio + language -> {"text": ...} (voice questions)
    GET  /api/sample/{name}
    GET  /api/samples      (helper: list of sample file names)
    /                      static frontend from ../frontend, if present

Privacy: nothing is written to disk, and no request body, file, value or model
output is logged (nor audio or transcripts). Only route, status and error types reach the logs. To spare
the free AI quota, llm.py keeps up to 100 recent validated AI answers in process
memory (LRU, 1 h TTL; see LLM_CACHE_SIZE / LLM_CACHE_TTL_SECONDS); they vanish
on restart.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
from pathlib import Path
from typing import AsyncIterator

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

from . import critical, llm, prompts  # noqa: E402  (after load_dotenv)
from .panel import compute_changes, enrich_panel, merge_readings  # noqa: E402
from .schemas import (  # noqa: E402
    Change,
    ChatRequest,
    ExplainItem,
    ExplainRequest,
    ExplainResponse,
    Panel,
    Language,
    Pattern,
    RedFlag,
    TranscribeResponse,
)

FRONTEND_DIR = ROOT / "frontend"
SAMPLES_DIR = ROOT / "samples"

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_IMAGES = 5
MAX_PDF_PAGES = 20
MAX_HISTORY = 10
MAX_CHAT_PANELS = 11
MAX_CHAT_MESSAGES = 40
# Images above this size or edge length are re-encoded before sending to the
# models (Gemini inline requests are limited to ~20 MB in total; Claude accepts
# up to 5 MB per image).
IMAGE_MAX_BYTES = 3 * 1024 * 1024
IMAGE_MAX_EDGE = 3000
# Voice questions: at most 60 s of compressed speech, far below this limit.
MAX_AUDIO_BYTES = 5 * 1024 * 1024

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("lablens")
# SDK debug logging would print request bodies; keep library loggers quiet.
for _name in ("httpx", "httpx2", "anthropic", "google_genai", "google.genai"):
    logging.getLogger(_name).setLevel(logging.WARNING)

app = FastAPI(title="LabLens API", version="1.0.0", docs_url="/api/docs", openapi_url="/api/openapi.json")

_default_origins = (
    "http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500,http://127.0.0.1:5500,"
    "http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173"
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", _default_origins).split(",") if o.strip()],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------
# Errors: always {"error": code, "message": text}
# --------------------------------------------------------------------------


class APIError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(code)
        self.status, self.code, self.message = status, code, message


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code, "message": message})


@app.exception_handler(APIError)
async def _api_error(_: Request, exc: APIError) -> JSONResponse:
    return _err(exc.status, exc.code, exc.message)


@app.exception_handler(llm.LLMError)
async def _llm_error(_: Request, exc: llm.LLMError) -> JSONResponse:
    return _err(exc.status, exc.code, exc.message)


@app.exception_handler(RequestValidationError)
async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Report field locations only; never echo the submitted values.
    fields = sorted({".".join(str(p) for p in e.get("loc", ()) if p != "body") for e in exc.errors()})
    msg = "Invalid request" + (f": check {', '.join(f for f in fields if f)[:300]}" if fields else ".")
    return _err(422, "invalid_request", msg)


@app.exception_handler(StarletteHTTPException)
async def _http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    code = {404: "not_found", 405: "method_not_allowed"}.get(exc.status_code, "http_error")
    return _err(exc.status_code, code, str(exc.detail) if exc.status_code != 404 else "Not found.")


@app.exception_handler(Exception)
async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
    log.error("Unhandled %s on %s", type(exc).__name__, request.url.path)
    return _err(500, "internal_error", "Something went wrong on our side. Please try again.")


# --------------------------------------------------------------------------
# Health
# --------------------------------------------------------------------------


@app.get("/api/health")
async def health() -> dict:
    return {
        "ok": True,
        "verifier": llm.verifier_kind(),
        "primary": llm.primary_kind(),
        "transcribe": llm.transcribe_available(),
    }


# --------------------------------------------------------------------------
# Upload validation
# --------------------------------------------------------------------------

_HEIF_BRANDS = {b"heic", b"heix", b"hevc", b"hevx", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1", b"avif"}


def detect_type(data: bytes) -> str | None:
    """Detect the real file type from magic bytes (never trust the filename)."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    if data[4:8] == b"ftyp" and data[8:12] in _HEIF_BRANDS:
        return "heic"
    return None


def prepare_image(data: bytes, media_type: str) -> tuple[bytes, str]:
    """Apply EXIF rotation and shrink very large photos. Small, upright images
    are passed through unchanged so the models see the original pixels."""
    from PIL import Image, ImageOps

    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except Exception:
        raise APIError(400, "unreadable_file", "This image could not be opened. Please try another photo.") from None
    orientation = img.getexif().get(0x0112, 1) if hasattr(img, "getexif") else 1
    too_big = len(data) > IMAGE_MAX_BYTES or max(img.size) > IMAGE_MAX_EDGE
    if orientation in (None, 1) and not too_big:
        return data, media_type
    img = ImageOps.exif_transpose(img)
    if max(img.size) > IMAGE_MAX_EDGE:
        img.thumbnail((IMAGE_MAX_EDGE, IMAGE_MAX_EDGE))
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=90)
    return out.getvalue(), "image/jpeg"


def check_pdf(data: bytes) -> None:
    import pymupdf

    try:
        doc = pymupdf.open(stream=data, filetype="pdf")
    except Exception:
        raise APIError(400, "unreadable_file", "This PDF could not be opened.") from None
    with doc:
        if doc.needs_pass:
            raise APIError(400, "encrypted_pdf", "This PDF is password-protected. Please upload an unlocked copy.")
        if doc.page_count > MAX_PDF_PAGES:
            raise APIError(
                400, "too_many_pages", f"This PDF has {doc.page_count} pages; the limit is {MAX_PDF_PAGES}."
            )


async def read_uploads(files: list[UploadFile]) -> list[tuple[bytes, str]]:
    if not files:
        raise APIError(400, "no_files", "Please upload a photo or PDF of your lab report.")
    if len(files) > MAX_IMAGES:
        raise APIError(400, "too_many_files", f"Please upload at most {MAX_IMAGES} photos at once.")
    out: list[tuple[bytes, str]] = []
    for f in files:
        data = await f.read(MAX_FILE_BYTES + 1)
        if len(data) > MAX_FILE_BYTES:
            raise APIError(413, "file_too_large", "Each file must be 10 MB or smaller.")
        if not data:
            raise APIError(400, "empty_file", "One of the files is empty.")
        kind = detect_type(data)
        if kind == "heic":
            raise APIError(
                415,
                "unsupported_type",
                "HEIC/HEIF photos are not supported yet. Please export the photo as JPEG or PNG "
                "(on iPhone: Settings → Camera → Formats → Most Compatible) and try again.",
            )
        if kind is None:
            raise APIError(415, "unsupported_type", "Please upload JPEG, PNG or WebP photos, or one PDF.")
        out.append((data, kind))
    pdfs = [d for d, k in out if k == "application/pdf"]
    if pdfs and len(out) > 1:
        raise APIError(400, "mixed_files", "Please upload either one PDF or up to 5 photos, not both.")
    if pdfs:
        check_pdf(pdfs[0])
        return out
    return [prepare_image(d, k) for d, k in out]


# --------------------------------------------------------------------------
# Extract
# --------------------------------------------------------------------------

VERIFY_FAILED_WARNING = "The second check could not run this time, so the values were not double-checked."


@app.post("/api/extract", response_model=Panel)
async def extract(files: list[UploadFile] = File(...)) -> Panel:
    payload = await read_uploads(files)
    primary_task = asyncio.create_task(llm.extract_primary(payload))
    verifier_task = asyncio.create_task(llm.extract_verifier(payload))
    try:
        primary = await primary_task
    except BaseException:
        verifier_task.cancel()
        raise
    verifier_reading = None
    verifier_name = "none"
    verify_failed = False
    try:
        verifier_reading, verifier_name = await verifier_task
    except Exception as exc:  # the verifier never fails the request
        log.warning("Verifier failed: %s", type(exc).__name__)
        verify_failed = True
    panel = merge_readings(primary, verifier_reading, verifier_name)
    if verify_failed:
        panel.warnings.append(VERIFY_FAILED_WARNING)
    return panel


# --------------------------------------------------------------------------
# Explain
# --------------------------------------------------------------------------


def compact_results(panel: Panel) -> list[dict]:
    return [
        {
            "id": r.id,
            "name": r.name,
            "test": r.display_name_en,
            "value": r.value_text,
            "unit": r.unit,
            "lab_range": r.ref_text,
            "status": r.flag,
            **({"standard_value": f"{r.std_value:g} {r.std_unit}"} if r.std_value is not None else {}),
        }
        for r in panel.results
    ]


def compact_panel(panel: Panel) -> dict:
    return {
        "date": panel.collected_date,
        "lab": panel.lab_name,
        "results": [
            {
                "test": r.display_name_en or r.name,
                "name": r.name,
                "value": r.value_text,
                "unit": r.unit,
                "lab_range": r.ref_text,
                "status": r.flag,
            }
            for r in panel.results
        ],
    }


def profile_dict(profile) -> dict:
    return {"sex": profile.sex, "age": profile.age, "pregnant": profile.pregnant}


@app.post("/api/explain", response_model=ExplainResponse)
async def explain(req: ExplainRequest) -> ExplainResponse:
    lang = req.language
    panel = enrich_panel(req.panel)
    if not panel.results:
        raise APIError(400, "empty_panel", "There are no values to explain.")
    history = [enrich_panel(p) for p in req.history[:MAX_HISTORY]]
    rule_flags = critical.check(panel.results, lang)
    changes = compute_changes(panel, history)

    user_text = prompts.explain_user_text(
        lab_data_json=llm.to_json({"date": panel.collected_date, "lab": panel.lab_name,
                                   "results": compact_results(panel)}),
        history_json=llm.to_json([compact_panel(p) for p in history]),
        changes_json=llm.to_json(
            [{k: c[k] for k in ("key", "direction", "previous", "current", "unit", "previous_date")} for c in changes]
        ),
        profile_json=llm.to_json(profile_dict(req.profile)),
        notes=req.profile.notes,
        language=lang,
        level=req.level,
    )
    out = await llm.explain(user_text)
    return assemble_explanation(panel, out, rule_flags, changes, lang)


def assemble_explanation(panel: Panel, out, rule_flags: list[RedFlag], changes: list[dict], lang: str) -> ExplainResponse:
    """Merge the LLM's texts with code-computed facts. Statuses, rule flags and
    change directions always come from code; unknown ids are dropped."""
    ids = {r.id for r in panel.results}
    plain = {i.id: i.plain for i in out.items if i.id in ids}
    items = [
        ExplainItem(id=r.id, plain=plain.get(r.id) or prompts.MISSING_ITEM_TEXT[lang], status=r.flag)
        for r in panel.results
    ]
    patterns = []
    for p in out.patterns:
        rids = [i for i in p.result_ids if i in ids]
        if rids:
            patterns.append(Pattern(title=p.title, result_ids=rids, explanation=p.explanation,
                                    questions_for_doctor=p.questions_for_doctor))
    red_flags = list(rule_flags)
    ruled = {f.result_id for f in rule_flags}
    for f in out.red_flags:
        if f.result_id in ids and f.result_id not in ruled:
            red_flags.append(RedFlag(result_id=f.result_id, level=f.level, message=f.message, source="ai"))
            ruled.add(f.result_id)
    red_flags.sort(key=lambda f: 0 if f.level == "urgent" else 1)
    texts = {c.key: c.text for c in out.changes}
    change_list = [
        Change(key=c["key"], direction=c["direction"],
               text=texts.get(c["key"]) or prompts.CHANGE_FALLBACK[lang][c["direction"]])
        for c in changes
    ]
    return ExplainResponse(
        summary=out.summary,
        items=items,
        patterns=patterns,
        red_flags=red_flags,
        changes=change_list,
        doctor_questions=out.doctor_questions,
        disclaimer=prompts.DISCLAIMER[lang],
    )


# --------------------------------------------------------------------------
# Chat (SSE)
# --------------------------------------------------------------------------


def sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


def chat_messages(req: ChatRequest) -> list[dict]:
    msgs = [{"role": m.role, "content": m.content} for m in req.messages][-MAX_CHAT_MESSAGES:]
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    if not msgs or msgs[-1]["role"] != "user":
        raise APIError(422, "invalid_request", "The last chat message must be from the user.")
    return msgs


@app.post("/api/chat")
async def chat(req: ChatRequest) -> StreamingResponse:
    msgs = chat_messages(req)
    panels = [enrich_panel(p) for p in req.panels[:MAX_CHAT_PANELS]]
    system = prompts.chat_system(
        panels_json=llm.to_json([{**compact_panel(p), "results": compact_results(p)} for p in panels]),
        profile_json=llm.to_json(profile_dict(req.profile)),
        notes=req.profile.notes,
        language=req.language,
    )

    async def events() -> AsyncIterator[str]:
        try:
            async for delta in llm.chat_stream(system, msgs):
                if delta:
                    yield sse({"delta": delta})
            yield sse({"done": True})
        except llm.LLMError as exc:
            yield sse({"error": exc.code, "message": exc.message})
        except Exception as exc:
            log.error("Chat stream failed: %s", type(exc).__name__)
            yield sse({"error": "internal_error", "message": "Something went wrong. Please try again."})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# --------------------------------------------------------------------------
# Transcribe (voice questions)
# --------------------------------------------------------------------------

# ISO BMFF brands of plain audio/video files (Safari's MediaRecorder writes audio/mp4).
_MP4_BRANDS = {b"M4A ", b"M4B ", b"mp41", b"mp42", b"isom", b"iso2", b"iso4", b"iso5", b"iso6", b"dash", b"3gp4", b"3gp5"}


def detect_audio_type(data: bytes) -> str | None:
    """Audio container from magic bytes, as a MIME type Gemini accepts (never trust the client's type)."""
    if data.startswith(b"\x1a\x45\xdf\xa3"):  # EBML: WebM (Chrome, Edge, Firefox)
        return "audio/webm"
    if data.startswith(b"OggS"):  # Ogg Opus/Vorbis (Firefox)
        return "audio/ogg"
    if data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        return "audio/wav"
    if data[4:8] == b"ftyp" and data[8:12] in _MP4_BRANDS:  # MP4/M4A (Safari)
        return "audio/m4a"
    if data.startswith(b"fLaC"):
        return "audio/flac"
    if data.startswith(b"ID3") or (len(data) > 1 and data[0] == 0xFF and data[1] in (0xFB, 0xF3, 0xF2)):
        return "audio/mp3"
    if len(data) > 1 and data[0] == 0xFF and data[1] in (0xF1, 0xF9):  # ADTS AAC
        return "audio/aac"
    return None


@app.post("/api/transcribe", response_model=TranscribeResponse)
async def transcribe(audio: UploadFile = File(...), language: Language = Form("en")) -> TranscribeResponse:
    # Configuration first: without a Gemini key there is nothing to validate the upload for.
    if not llm.transcribe_available():
        raise APIError(503, "not_configured", "Voice input needs a GEMINI_API_KEY on the server.")
    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES:
        raise APIError(413, "file_too_large", "The recording must be 5 MB or smaller.")
    if not data:
        raise APIError(400, "empty_file", "The recording is empty.")
    kind = detect_audio_type(data)
    if kind is None:
        raise APIError(415, "unsupported_type", "Please send a WebM, Ogg, MP4/M4A, WAV, MP3, AAC or FLAC recording.")
    text = await llm.transcribe(data, kind, language)
    if not text:
        raise APIError(422, "no_speech", "No speech was recognised. Please try again a little closer to the microphone.")
    return TranscribeResponse(text=text)


# --------------------------------------------------------------------------
# Samples
# --------------------------------------------------------------------------

_SAMPLE_NAME = re.compile(r"^[A-Za-z0-9_-]+\.(png|jpg|jpeg|webp|pdf)$")


def _sample_files() -> list[str]:
    if not SAMPLES_DIR.is_dir():
        return []
    return sorted(p.name for p in SAMPLES_DIR.iterdir() if p.is_file() and _SAMPLE_NAME.match(p.name))


@app.get("/api/samples")
async def list_samples() -> dict:
    return {"samples": _sample_files()}


@app.get("/api/sample/{name}")
async def get_sample(name: str) -> FileResponse:
    if not _SAMPLE_NAME.match(name) or name not in _sample_files():
        raise APIError(404, "not_found", "No such sample.")
    return FileResponse(SAMPLES_DIR / name)


# --------------------------------------------------------------------------
# Static frontend (mounted last so /api/* wins)
# --------------------------------------------------------------------------

if FRONTEND_DIR.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")
else:

    @app.get("/", include_in_schema=False)
    async def _no_frontend() -> HTMLResponse:
        return HTMLResponse(
            "<!doctype html><meta charset=utf-8><title>LabLens API</title>"
            "<p>LabLens API is running. The frontend folder was not found; see <a href=/api/docs>/api/docs</a>.</p>"
        )
