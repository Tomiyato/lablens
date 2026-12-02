# LabLens — lab results in plain language

Hackathon: SLAY HACKS 2026 (Devpost), deadline 2026-12-07. Solo entrant. Judged on innovation, technical execution, UX, presentation/impact, responsible AI.

## Product

A web app: the user uploads a photo or PDF of a lab report (blood test etc.). The app
1. extracts every test value with **two independent AI models** (Claude reads, a second model verifies); mismatches are highlighted and the user confirms or edits values before anything is explained;
2. explains each value in plain language (EN / RU / KK), using the lab's own reference ranges from the form;
3. finds **patterns across indicators** (e.g. low ferritin + low hemoglobin + low MCV → "ask your doctor about iron deficiency") — phrased as questions for a doctor, never a diagnosis;
4. shows **red flags** from a deterministic critical-value table (code, not the LLM) plus the LLM's judgement: "contact a doctor today";
5. keeps a **history in the browser only** (no server storage) and shows **trends** per analyte across panels, with units normalised;
6. **translates foreign forms and converts units** (mg/dL ↔ mmol/L etc.) with a deterministic conversion table;
7. produces a **one-page doctor summary** (print / save as PDF from the browser);
8. offers a **chat** about the user's results and history.

Responsible-AI rules, everywhere: no diagnoses, no treatment or dosage advice; always "discuss with your doctor"; the visible disclaimer is part of the UI; the server stores nothing and logs no health content.

## Layout

```
SLAY/
  SPEC.md                 (this file, owner: orchestrator)
  README.md               (owner: backend builder; frontend builder adds a UI section at the end)
  .env.example  .gitignore  requirements.txt  Dockerfile  render.yaml   (owner: backend builder)
  backend/                (owner: backend builder)
    main.py               FastAPI app; serves /api/* and the static frontend from ../frontend at "/"
    llm.py                Claude + verifier calls
    units.py              deterministic unit conversion + analyte name normalisation
    critical.py           deterministic critical-value table
    schemas.py            pydantic models (the contract below)
    prompts.py
    tests/                pytest; units, critical, merge/compare logic, API with LLM mocked
  samples/                (owner: backend builder) synthetic lab report images for demo/tests
  frontend/               (owner: frontend builder) static, no build step
    index.html  app.js  i18n.js  storage.js  styles.css  demo-data.js
```

## Stack

- Python 3.12, FastAPI, uvicorn, pydantic v2, `anthropic` SDK, `google-genai` SDK, python-dotenv, pymupdf (PDF → page images if needed; Claude also accepts PDF as a `document` block directly).
- Frontend: plain HTML/CSS/JS (ES modules), Chart.js from a CDN, no framework, no build. Print stylesheet for the doctor summary (supports Cyrillic/Kazakh, unlike jsPDF).
- Config via `.env`: `ANTHROPIC_API_KEY` (required), `GEMINI_API_KEY` (optional), `CLAUDE_MODEL=claude-opus-5-5`, `VERIFIER_MODEL` (Gemini model id, default a current Gemini Flash model — check the google-genai docs for a valid id), `CLAUDE_VERIFIER_MODEL=claude-sonnet-5-5` (used as the verifier when no Gemini key).
- Deploy target: Render (free web service, Dockerfile). `render.yaml` included.

## Claude API usage (from the official skill docs — do not guess other shapes)

```python
import anthropic
client = anthropic.Anthropic()          # reads ANTHROPIC_API_KEY
# Structured output with pydantic:
resp = client.messages.parse(
    model="claude-opus-5-5", max_tokens=16000,
    output_config={"effort": "medium"},
    messages=[{"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64}},
        # PDF: {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64}}
        {"type": "text", "text": "..."}]}],
    output_format=MyPydanticModel,
)
obj = resp.parsed_output
```
- Model `claude-opus-5-5`. Thinking is adaptive by default on this model; do NOT send `thinking: disabled` or `budget_tokens` (400). Do not use assistant prefill (400). Do not use forced `tool_choice`.
- Check `resp.stop_reason == "refusal"` and return a clean error to the client.
- Error handling: catch `anthropic.RateLimitError`, `anthropic.APIStatusError`, `anthropic.APIConnectionError` separately → HTTP 429/502/503 with a JSON `{"error": code, "message": ...}`.
- Chat streaming: `with client.messages.stream(model=..., max_tokens=..., system=..., messages=...) as stream: for text in stream.text_stream: ...` → server-sent events.

## API contract (backend ↔ frontend)

All JSON; errors are `{"error": "<code>", "message": "<human text>"}` with a 4xx/5xx status.

### `GET /api/health` → `{"ok": true, "verifier": "gemini" | "claude" | "none"}`

### `POST /api/extract` (multipart: `files` = 1–5 images (jpeg/png/webp/heic→reject politely) or one PDF; max 10 MB each)
Response `Panel`:
```json
{
  "lab_name": "Invitro", "collected_date": "2026-11-20" | null,
  "source_language": "ru",
  "results": [{
    "id": "r1",
    "name": "Ферритин",            // as printed
    "key": "ferritin",             // normalised analyte key from units.py, or null if unknown
    "display_name_en": "Ferritin",
    "value": 8.2, "value_text": "8.2",   // value null when non-numeric (e.g. "negative")
    "unit": "ng/mL",
    "ref_low": 10, "ref_high": 120, "ref_text": "10–120",
    "flag": "low" | "high" | "normal" | "unknown",
    "std_value": 8.2, "std_unit": "ng/mL",   // converted to the canonical unit for this key (units.py); null if no conversion
    "verify": {"status": "agree" | "mismatch" | "missing_in_verifier" | "unverified", "verifier_value": "8.7" | null}
  }],
  "warnings": ["Page 2 was blurry"],
  "verifier": "gemini" | "claude" | "none"
}
```
Rules: Claude extraction and verifier extraction run concurrently. Match by `key`, else by normalised name. Numeric values agree when equal within 1 %. `flag` is computed in code from value vs ref range (not trusted from the LLM) when both exist.

### `POST /api/explain`
Request:
```json
{ "panel": <Panel with user-confirmed values>,
  "history": [<earlier Panels, newest first, max 10>],
  "profile": {"sex": "female"|"male"|null, "age": 24|null, "pregnant": false, "notes": "free text"},
  "language": "en"|"ru"|"kk", "level": "simple"|"detailed" }
```
Response:
```json
{
  "summary": "2–4 sentences",
  "items": [{"id": "r1", "plain": "what this test measures and what this value means", "status": "low|high|normal|unknown"}],
  "patterns": [{"title": "...", "result_ids": ["r1","r4"], "explanation": "...", "questions_for_doctor": ["..."]}],
  "red_flags": [{"result_id": "r7", "level": "urgent"|"soon", "message": "...", "source": "rule"|"ai"}],
  "changes": [{"key": "ferritin", "direction": "up"|"down"|"stable", "text": "..."}],
  "doctor_questions": ["..."],
  "disclaimer": "localised disclaimer"
}
```
`red_flags` with `source: "rule"` come from `critical.py` and are always included regardless of the LLM.

### `POST /api/chat` → `text/event-stream`
Request: `{"messages": [{"role": "user"|"assistant", "content": "..."}], "panels": [<Panels>], "profile": {...}, "language": "en"|"ru"|"kk"}`.
Stream events: `data: {"delta": "text"}` … then `data: {"done": true}`; on error `data: {"error": "...", "message": "..."}`.
The system prompt carries the responsible-AI rules and the user's panels as data.

### `GET /api/sample/{name}` → serves files from `samples/` (for the "Try a sample report" button).

## Deterministic tables (backend)

- `units.py`: analyte keys and aliases in EN/RU/KK (at least: hemoglobin, hematocrit, rbc, wbc, platelets, mcv, mch, ferritin, iron, transferrin_saturation, vitamin_b12, folate, vitamin_d, glucose, hba1c, total_cholesterol, ldl, hdl, triglycerides, creatinine, urea, alt, ast, bilirubin_total, tsh, ft4, crp, esr, sodium, potassium, calcium, magnesium, uric_acid). Canonical unit per key and standard conversion factors (e.g. glucose mg/dL ÷ 18.016 → mmol/L; cholesterol mg/dL ÷ 38.67; triglycerides ÷ 88.57; creatinine mg/dL × 88.42 → µmol/L; hemoglobin g/dL × 10 → g/L; vitamin D ng/mL × 2.496 → nmol/L; ferritin ng/mL = µg/L; B12 pg/mL × 0.7378 → pmol/L). Unknown units → no conversion, never guess.
- `critical.py`: conservative adult critical values in canonical units (e.g. potassium <2.8 or >6.2 mmol/L; sodium <120 or >160; glucose <2.8 or >25 mmol/L; hemoglobin <70 g/L; platelets <20 or >1000 ×10⁹/L; wbc <1.5 or >50 ×10⁹/L; creatinine >500 µmol/L; calcium <1.6 or >3.4 mmol/L). Comment that labs set their own limits.

## Frontend

- Screens (single page, hash routes): **Home** (upload/drag-drop/camera on mobile, "Try a sample report", privacy note) → **Check values** (table; mismatch rows highlighted with both values, inline edit, "Confirm") → **Results** (red-flag banner on top, summary, per-value cards with a range bar, patterns, questions for doctor) → **Trends** (Chart.js line per analyte with the reference band; analyte picker) → **Doctor summary** (print-ready one page) → **Chat** (streaming). **Profile & data** panel: sex/age/pregnant/notes, export JSON, import JSON, delete all.
- Storage: IndexedDB (or localStorage) only; nothing leaves the browser except the API calls above.
- i18n: EN / RU / KK for every UI string; language switcher in the header; explanation language follows it.
- Demo data: `demo-data.js` holds 3 synthetic panels for the same fictional person over 12 months (falling ferritin, rising vitamin D after supplementation, etc.) so trends and patterns show instantly for judges. Clearly labelled "Demo data".
- Visual: calm, clinical but warm; mobile-first, responsive, accessible (contrast, focus states, aria labels). Status colours never carry meaning alone (icon + text too).
- Always-visible footer disclaimer.

## Done criteria (whole project)
- `pytest` passes in `backend/tests` without API keys (LLM mocked).
- `uvicorn backend.main:app` serves the UI at `/`; with a real key, uploading `samples/` reports runs the full flow.
- Works with only `ANTHROPIC_API_KEY` set (verifier falls back to Claude Sonnet 5.5).
