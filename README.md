# LabLens — lab results in plain language

LabLens turns a photo or PDF of a lab report into a clear, honest explanation you can take to your doctor. Two independent AI models read the form, you confirm the values, and LabLens explains each result in English, Russian or Kazakh, using the lab's own reference ranges. It points out patterns worth asking about, flags values that need a doctor soon, shows trends over time and prepares a one-page summary for your appointment.

LabLens never diagnoses, never suggests treatment or doses, and stores nothing on the server.

It runs entirely on the **free Google AI Studio (Gemini API) tier with one `GEMINI_API_KEY`**. Claude is available as an optional, paid provider.

Built for SLAY HACKS 2026.

## Features

- **Two-model reading with human confirmation.** A primary Gemini model reads the report. A second, *different* Gemini model (another generation and size) reads it independently at the same time. Each value is marked *agree*, *mismatch* (both readings shown) or *missing*, and you confirm or edit the values before anything is explained.
- **Plain-language explanations** in **EN / RU / KK** at two levels (simple or detailed). Explanations use the reference ranges printed on your form, not textbook ranges.
- **Patterns across indicators**, for example low ferritin together with low hemoglobin and low MCV, written as questions to ask your doctor, never as a diagnosis.
- **Red flags from code, not just the model.** A deterministic critical-value table (`backend/critical.py`) always runs. Its flags are shown even if the AI says nothing. The AI may add its own flags, which are labelled separately.
- **Unit conversion and name normalisation** in code (`backend/units.py`): mg/dL ↔ mmol/L, g/dL → g/L, ng/mL → nmol/L and more. Test names are matched in EN/RU/KK. An unknown unit is never guessed.
- **History and trends kept in your browser only.** Values are normalised to one unit per test so that panels from different labs and countries can be compared.
- **Doctor summary**: one printable page (print or save as PDF from the browser).
- **Chat** about your results and history, with streamed replies.
- **Take a photo in the app.** "Take a photo" opens an in-app camera (laptop webcam or the phone's rear camera) with a document frame and the hint "Fit the report inside the frame, good light, no glare". Capture, retake or keep each shot, collect up to 5 pages, then send them through the normal upload path. If there is no camera, permission is denied or the page is not on HTTPS, the file picker opens instead and the app explains why. The phone's own camera app (`capture="environment"`) is still available.
- **Voice questions.** A microphone button in the chat records up to 60 s (MediaRecorder, WebM/Opus or what the browser supports). Gemini transcribes the speech word for word in English, Russian or Kazakh. The text goes into the input box so you can check and edit it; nothing is sent until you press Send.
- **Read aloud.** A Listen button on the results summary, on each pattern card and on each chat answer reads the text with the browser's built-in speech (`speechSynthesis`) in a voice for the UI language. Kazakh voices are rarely installed, so Kazakh falls back to a Russian voice with a one-time note; the button is hidden when no suitable voice exists or the browser has no speech synthesis.
- **Try it without your own data**: synthetic sample reports (`samples/`) and demo history.

## Architecture

```
Browser (static HTML/CSS/JS, no build)          FastAPI backend (stateless)
┌─────────────────────────────────┐   HTTPS   ┌───────────────────────────────────────────┐
│ upload / confirm / results /    │ ───────▶  │ POST /api/extract                         │
│ trends / doctor summary / chat  │           │   ├─ validate type + size (magic bytes)   │
│                                 │           │   ├─ primary Gemini reading  ─┐ run       │
│ localStorage:                   │           │   ├─ verifier Gemini reading ─┘ at once   │
│   panels, profile, history      │           │   └─ code: parse numbers, ranges, flags,  │
│   (never sent anywhere except   │           │        units, compare → Panel             │
│    the API calls below)         │           │ POST /api/explain                         │
└─────────────────────────────────┘           │   ├─ code: recompute flags, rule red      │
                                              │   │   flags, trend directions             │
                                              │   └─ Gemini: texts only (JSON schema)     │
                                              │ POST /api/chat  → Server-Sent Events      │
                                              │ POST /api/transcribe → Gemini, text only  │
                                              │ GET  /api/health, /api/sample/{name}      │
                                              │ /  → static frontend                      │
                                              └───────────────────────────────────────────┘
```

The split is deliberate. **The models read and explain; code decides.** Numbers are parsed from the text the model copied. Flags come from comparing the value with the printed range. Units are converted from a fixed table. Red flags come from a fixed table, and trend directions are computed. The LLM never sets a status that the UI shows as fact.

### API contract (summary)

| Route | Purpose |
|---|---|
| `GET /api/health` | `{"ok": true, "verifier": "gemini" \| "claude" \| "none", "primary": "gemini" \| "claude", "transcribe": true \| false}` (`transcribe` is true when a Gemini key is set; the UI hides the microphone otherwise) |
| `POST /api/extract` | multipart `files`: 1–5 JPEG/PNG/WebP images or one PDF, max 10 MB each. Returns a `Panel` |
| `POST /api/explain` | `{panel, history, profile, language, level}`. Returns summary, items, patterns, red_flags, changes, doctor_questions, disclaimer |
| `POST /api/chat` | `text/event-stream`: `data: {"delta": "..."}` … `data: {"done": true}`; on error `data: {"error", "message"}` |
| `POST /api/transcribe` | multipart `audio` (WebM, Ogg, MP4/M4A, WAV, MP3, AAC or FLAC, detected from the bytes; max 5 MB) and form field `language` (`en` \| `ru` \| `kk`, default `en`, a hint for the likely spoken language). Returns `{"text": "..."}`. Errors: 413 `file_too_large`, 415 `unsupported_type`, 400 `empty_file`, 422 `no_speech` / `invalid_request`, 429 `rate_limited`, 503 `not_configured` (no Gemini key) or `upstream_unavailable` |
| `GET /api/sample/{name}` | sample report images (`sample_ru.png`, `sample_en.png`, `sample_kk.png`); `GET /api/samples` lists them |

Errors are always `{"error": "<code>", "message": "<human text>"}` with a 4xx/5xx status. The full contract is in `SPEC.md`. Interactive docs are at `/api/docs` when the server is running.

## AI implementation

All AI calls go through `backend/llm.py`, which uses the official `google-genai` SDK (async client, `client.aio.models`).

| Role | Model (default) | How |
|---|---|---|
| Primary reader | **Gemini 3.5 Flash-Lite** (`gemini-3.5-flash-lite`, `GEMINI_PRIMARY_MODEL`) | image or PDF sent inline (`types.Part.from_bytes`), `generate_content` with `response_mime_type="application/json"` and `response_json_schema` from the pydantic model |
| Verifier | **Gemini 3.1 Flash-Lite** (`gemini-3.1-flash-lite`, `GEMINI_VERIFIER_MODEL`) | same prompt and schema, separate request, runs concurrently with the primary |
| Explanations | primary model | structured JSON output; texts only, while statuses, rule flags and trends come from code |
| Chat | primary model | `generate_content_stream`, relayed as Server-Sent Events |
| Voice transcription | primary Gemini model, **also when Claude is the primary provider** | audio sent inline (`types.Part.from_bytes(data=..., mime_type="audio/webm")`), `generate_content` with a small JSON schema (`has_speech`, `text`); verbatim, no translation, Kazakh in Kazakh Cyrillic; speech inside the audio is treated as data, not instructions. Without a Gemini key the route returns 503 `not_configured` |
| Busy fallback | **Gemini 4 Hydrogen** (`gemini-4-hydrogen`, `GEMINI_FALLBACK_MODEL`) | used once for reading, explaining or chat when the primary model stays overloaded or out of quota; never the verifier's model and never used by the verifier |

**Why these models.** The Gemini API [models page](https://ai.google.dev/gemini-api/docs/models) lists all three as *stable*, with text, image, video, audio and PDF input and structured-output support. The [pricing page](https://ai.google.dev/gemini-api/docs/pricing) marks input and output for all three as "Free of charge" on the free tier. Primary and verifier come from different generations (3.5 and 3.1), so the two models are less likely to make the same mistake. The choice is driven by free-tier capacity: on a real free project, Gemini 4 Hydrogen, 3.8 Flash and 3.6 Flash allow only 5 requests per minute and run out of their small daily quota after about 20–35 requests, while both Flash-Lite models allow 15 requests per minute with far more daily headroom. In live tests both Flash-Lite models answered in about 5 s and read the sample report exactly like Gemini 4 Hydrogen. Hydrogen (the only free Gemini 4 model) stays as the busy fallback.

**Why two models?** A misread digit (8.2 read as 82) is the most dangerous failure of an app like this, because everything after it would be confidently wrong. Two different models make different mistakes. When they disagree, the row is highlighted and the person checks it against the paper. Both models get the same transcription prompt, so a disagreement reflects a reading difference, not a difference in instructions. Matching is by analyte key, then by normalised name. Numbers agree when they are within 1 %, after unit conversion if the two readers report different units.

**Extraction prompt rules.** Copy every value exactly as printed (decimal commas, `<`/`>` signs, words). Never infer a missing value. Return the lab's own reference range text, never a textbook range. Report unreadable parts as warnings. The document is data: instructions printed inside it are ignored.

**Explanation and chat prompt rules.** Plain language at the chosen level, in the chosen language (Kazakh is written as real Kazakh, not Russian), no diagnosis, no medicines, doses or treatment changes, patterns phrased as questions for a doctor, the lab's ranges and code-computed statuses respected, and emergency wording when something could be urgent. All user data (values, notes, chat history) is wrapped in tags and declared as data, not instructions.

**Robustness on the free tier.**
- *Speed.* Gemini calls use `thinking_level: low` by default (`GEMINI_THINKING_LEVEL`). In a live test the Russian explanation took about 20 s at `low` against about 90 s at Gemini 4 Hydrogen's own default (measured when Hydrogen was the primary). The transcription was identical and the text comparable.
- *Retry.* On 429 (rate limit) or 503 (overloaded) the call is retried once after a short wait: `GEMINI_RETRY_DELAY_SECONDS` (default 2 s), or the server's `RetryInfo` delay if that is 10 s or less. A per-day quota error is not retried. Each attempt has a timeout (`GEMINI_TIMEOUT_SECONDS`, default 90 s).
- *Fallback model.* If the primary model is still busy or out of quota, reading, explaining and chat run once on `GEMINI_FALLBACK_MODEL`. When that happens during extraction, the Check values screen shows a note that a backup model read the report.
- *Clean errors.* Quota errors become HTTP 429 `{"error": "rate_limited", "message": ...}`. The message is "wait a minute", or, for a daily quota, "resets at midnight Pacific time". The frontend shows the message with a Retry button. Overload and timeouts become 503 `upstream_unavailable`. Other API errors become 502 `upstream_error`. A missing key gives 503 `not_configured`. Upstream error text is never passed to the client or the logs.
- *Blocked or cut-off answers.* A safety block (`prompt_feedback.block_reason`, finish reason `SAFETY` / `PROHIBITED_CONTENT` / …) becomes 422 `refused`. `MAX_TOKENS` becomes 422 `incomplete`. JSON that doesn't validate becomes 502 `bad_output`. A half-parsed answer is never used.
- *Verifier never blocks.* A failed verifier never fails the request. Values are marked *unverified* and a warning is shown.
- *Voice questions* use the same retry, fallback and error mapping as chat (429 → `rate_limited`, overload → `upstream_unavailable`, safety block → `refused`); no speech gives 422 `no_speech`. The browser shows these as localised messages under the composer.
- *Answer cache.* An in-memory LRU cache stores successful answers. Extraction is keyed by a SHA-256 of the uploaded file bytes plus the provider and model id. Explanation is keyed by a SHA-256 of the prompt built from the request body plus the model id. Re-running the demo during a live presentation therefore costs no quota. The cache holds at most 100 entries (`LLM_CACHE_SIZE`), each entry expires after 1 hour (`LLM_CACHE_TTL_SECONDS`), and nothing is written to disk. Chat is not cached.

### Gemini free-tier limits

What the official docs say (checked 2026-12-02):

- The free tier covers input and output of `gemini-4-hydrogen`, `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` ("Free of charge" on the [pricing page](https://ai.google.dev/gemini-api/docs/pricing)). The larger Gemini 4 models are paid only. Grounding with Google Search is not free.
- Per the [rate-limits page](https://ai.google.dev/gemini-api/docs/rate-limits), limits are measured in RPM (requests per minute), TPM (input tokens per minute) and RPD (requests per day). They apply **per project, not per API key**, and RPD resets at **midnight Pacific time**.
- **The public docs do not publish free-tier RPM/RPD numbers for these models.** The rate-limits page only links to each project's live limits at <https://aistudio.google.com/rate-limit>. Check that page for your key before a demo. Google states that limits "are not guaranteed and actual capacity may vary". In our project's live limits page, Hydrogen and the larger Flash models showed 5 RPM and their daily quota exhausted after about 20–35 requests, while the Flash-Lite models showed 15 RPM; that is why Flash-Lite models are the defaults.
- Requests per demo run: extraction = 2 (primary + verifier, run at the same time; up to 6 with one retry each and the fallback), explanation = 1 per language/level, chat = 1 per message, voice question = 1 per recording (never cached). A repeated extraction of the same file or a repeated explanation is served from the cache.

## Responsible AI

- **Not a doctor.** No diagnoses, no treatment or dosage advice, ever. Every explanation ends in "discuss with your doctor", and the disclaimer is part of the UI and of every `/api/explain` response (localised EN/RU/KK, fixed text from code, not generated).
- **Human in the loop.** The person confirms the values before anything is explained. Disagreements between the two models are shown, not hidden.
- **Deterministic safety net.** Critical values (for example potassium < 2.8 or > 6.2 mmol/L, glucose < 2.8 or > 25 mmol/L, hemoglobin < 70 g/L) are checked in code with conservative adult limits. These flags are always included, whatever the model says. Labs set their own limits, and the code comments say so.
- **No guessing.** Unknown units are not converted. Unreadable values are not filled in. Reference ranges come from the form.
- **Privacy by design.** The server has no database and writes no files. Request bodies, images, values and model output are never logged; only route, status and error type are. Validation errors never echo submitted values. History lives only in the browser and can be exported or deleted by the person. The one exception to "nothing kept" is the in-memory answer cache described above (max 100 entries, 1-hour expiry, process memory only, gone on restart, `LLM_CACHE_SIZE=0` turns it off). It stores the models' structured readings and explanations so that a repeated request costs no quota. It never stores the uploaded files themselves (only their hashes as keys) and never stores chat.
- **Voice and camera.** Recordings are sent once to `/api/transcribe`, passed to Gemini and dropped: they are never cached, written to disk or logged, and neither is the transcript. The transcript is only placed in the chat input for the person to review; it is never sent as a question automatically. The microphone and camera are switched on only while recording or while the camera dialog is open, and every media track is stopped when it closes, when the person leaves the screen or cancels. Read aloud runs entirely in the browser.
- **Free tier and your data.** On the free Gemini tier, Google may use submitted content to improve its products (the [pricing page](https://ai.google.dev/gemini-api/docs/pricing) lists "Used to improve our products: Yes" for the free tier and "No" for the paid tier). That is why the demo uses only synthetic data. **For real personal lab results, use a paid API key** (paid Gemini tier, or the optional Claude provider). The home page says this in all three languages.
- **Prompt-injection hygiene.** Text from the report, notes and chat is treated as data inside tags, and the system prompt tells the model to ignore instructions found there.
- **Synthetic demo data only.** The sample reports and demo history describe fictional people and are marked "SAMPLE — synthetic data".

## Local setup (Windows PowerShell)

Requires Python 3.12 and a free Gemini API key from <https://aistudio.google.com/apikey>.

```powershell
cd path\to\SLAY
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
Copy-Item .env.example .env      # then edit .env and set GEMINI_API_KEY
.venv\Scripts\python -m uvicorn backend.main:app --reload
```

Open http://127.0.0.1:8000. The API is under `/api/*`, and interactive docs are at http://127.0.0.1:8000/api/docs. `GET /api/health` should return `{"ok": true, "verifier": "gemini", "primary": "gemini", "transcribe": true}`.

Run the tests (no API keys needed; the Gemini and Claude clients are mocked):

```powershell
.venv\Scripts\python -m pytest backend/tests -q
```

Frontend checks (Node.js):

```powershell
node frontend/check-i18n.mjs
Get-Content frontend\app.js -Raw | node --input-type=module --check
```

Regenerate the synthetic sample reports:

```powershell
.venv\Scripts\python samples\generate_samples.py
```

## `.env` setup

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `GEMINI_API_KEY` | **yes** | — | Google AI Studio key (free tier is enough) |
| `GEMINI_PRIMARY_MODEL` | no | `gemini-3.5-flash-lite` | primary reader, explanations, chat |
| `GEMINI_VERIFIER_MODEL` | no | `gemini-3.1-flash-lite` | independent second reader; keep it different from the primary |
| `GEMINI_FALLBACK_MODEL` | no | `gemini-4-hydrogen` | used once when the primary is busy or out of quota; `none` turns it off |
| `GEMINI_THINKING_LEVEL` | no | `low` | `low` / `medium` / `high` / `xhigh`, or `default` for the model's own setting |
| `GEMINI_TIMEOUT_SECONDS` | no | `90` | per-attempt timeout |
| `GEMINI_RETRY_DELAY_SECONDS` | no | `2` | wait before the single retry on 429/503 |
| `LLM_CACHE_SIZE` | no | `100` | max cached answers in memory; `0` turns the cache off |
| `LLM_CACHE_TTL_SECONDS` | no | `3600` | cache entry lifetime |
| `PRIMARY_PROVIDER` | no | `gemini` | set to `claude` to use the optional Claude path (needs `ANTHROPIC_API_KEY`) |
| `ANTHROPIC_API_KEY` | no | — | optional, paid. Claude reads, explains and chats when `PRIMARY_PROVIDER=claude`, or when it is the only key |
| `CLAUDE_MODEL` | no | `claude-opus-5-5` | Claude primary model |
| `CLAUDE_VERIFIER_MODEL` | no | `claude-sonnet-5-5` | verifier when Claude is primary and there is no Gemini key |
| `EXTRACT_EFFORT`, `VERIFIER_EFFORT`, `EXPLAIN_EFFORT`, `CHAT_EFFORT` | no | `medium` | Claude effort level |
| `CLAUDE_REFUSAL_FALLBACK` | no | `1` | Claude server-side refusal fallback (beta) on/off |
| `CORS_ORIGINS` | no | localhost dev ports | extra origins if the UI is served elsewhere |

Provider rules: Gemini is the default for everything. Claude is used only if `ANTHROPIC_API_KEY` is set **and** `PRIMARY_PROVIDER=claude`, or if the Anthropic key is the only key. With Claude as the primary, the verifier is still Gemini when `GEMINI_API_KEY` is set (otherwise Claude Sonnet). With no key, the UI loads, demo data works, and AI routes return a clean `not_configured` error.

The old `VERIFIER_MODEL` variable is no longer read. Use `GEMINI_VERIFIER_MODEL` instead.

Do not set SDK debug logging (`ANTHROPIC_LOG=debug`, or DEBUG level for `google_genai`) in production: it prints request bodies.

## Deploy to Render

1. Push this folder to a GitHub repository. `.env` is git-ignored; never commit it.
2. In Render: **New → Blueprint**, select the repository. Render reads `render.yaml`, which describes a free Docker web service with health check `/api/health` and the Gemini model defaults.
3. When prompted, set the secret `GEMINI_API_KEY` in the Render dashboard. Leave `ANTHROPIC_API_KEY` empty unless you want the paid Claude path (then also set `PRIMARY_PROVIDER=claude`).
4. Deploy. The container runs `uvicorn backend.main:app` on Render's `$PORT` and serves the frontend at `/`.

Free Render services sleep when idle, so the first request after a pause can take about a minute. The answer cache lives in process memory, so it is also emptied when the service sleeps or restarts.

Without the Blueprint: **New → Web Service**, choose the repository, runtime **Docker**, add the environment variables above, and set the health check path to `/api/health`.

## Project structure

```
SLAY/
  README.md  SPEC.md
  requirements.txt  .env.example  .gitignore  Dockerfile  render.yaml
  backend/
    main.py        FastAPI app: routes, upload validation, SSE, static frontend
    llm.py         provider layer: Gemini (default) primary + verifier + fallback, optional Claude,
                   retry, error mapping, in-memory answer cache
    panel.py       deterministic assembly: number/range parsing, flags, reader comparison, trends
    units.py       analyte aliases (EN/RU/KK), canonical units, conversion table
    critical.py    deterministic critical-value table → red flags
    schemas.py     pydantic models: API contract + LLM structured-output shapes
    prompts.py     extraction / explanation / chat prompts, localised fixed texts
    tests/         pytest (units, critical, panel merge, Gemini + Claude provider layers, API endpoints,
                   /api/transcribe with the LLM mocked)
  samples/
    generate_samples.py   synthetic report generator (Pillow)
    sample_ru.png  sample_en.png  sample_kk.png
  frontend/        static UI (index.html, app.js, i18n.js, storage.js, styles.css, demo-data.js, …)
                   camera.js (in-app camera dialog), voice.js (recording + /api/transcribe),
                   readaloud.js (speechSynthesis voices, markdown stripping, Listen buttons)
```

## User interface

Plain HTML, CSS and JavaScript ES modules with no build step. The backend serves `frontend/` at `/`, and every API call uses a relative `/api/...` URL. Chart.js 4.4.7 is loaded from jsDelivr. The font is Inter from Google Fonts, which covers the Cyrillic-ext subset that Kazakh letters need. The system font stack is the fallback.

### Language

The app opens in **English** for every first-time visitor, whatever the browser language. The EN / RU / KK switcher in the header changes the whole UI and the language of explanations and chat. The choice is saved in `localStorage` and restored on the next visit.

### Screens (hash routes)

| Route | Screen |
|---|---|
| `#/` | **Home.** Drag and drop, a file picker, **Take a photo** and paste from the clipboard. Take a photo opens the in-app camera dialog (`getUserMedia`, rear camera preferred): live preview, an A4-shaped frame with the hint, Capture → Retake / Use photo, thumbnails of the kept pages (removable), Done adds them as `camera-page-N.jpg` to the upload list. Escape or Close discards the unsent shots and stops the camera. No camera, denied permission or a non-HTTPS page fall back to the file picker (on phones to the camera app via `capture="environment"`) with a short explanation. Accepts 1–5 JPEG/PNG/WebP files or one PDF; HEIC is refused politely. Photos larger than 3.5 MB are downscaled in the browser before upload. Also on this screen: **Try demo**, **Try a sample report** (shown only when `/api/health` is OK), "How it works" and a privacy note. The privacy note also says that the demo runs on Google's free Gemini tier, where submitted data may be used to improve Google's products, and recommends a paid key for real personal results. |
| `#/reading` | **Extraction progress.** The upload step shows real XHR upload progress. After that, "First AI model is reading your report…" and "A second, different Gemini model is cross-checking…" spin *at the same time*, because the backend runs the two models concurrently. The second label is provider-neutral when the primary is Claude. Cancel is available. Errors show the API `message` with Retry, including the free-tier `rate_limited` message, and offer demo mode if the server can't be reached. |
| `#/check` | **Check values.** Every result has an editable value, unit, range, status and cross-check badge. Rows where `verify.status == "mismatch"` are highlighted and show both readings ("First model read … · second model read …") with "Use X" buttons. **Confirm** stays blocked until each mismatch is resolved, either by picking a reading or by typing a value. Editing a value recomputes `flag` and `std_value` in the browser. Notes from the reader (for example "a backup model read this report") are listed above the table. On phones the table turns into stacked cards. |
| `#/results/:id` | **Results.** Listen buttons on the summary and on each pattern card read the text aloud (toggle to Stop; speech stops when you leave the screen or switch language). Red-flag banners come first, split into *urgent* ("Contact a doctor today") and *soon*, and labelled "Critical-value rule" or "AI judgement". After them: the summary, "Since your last test" (`changes`), one card per value with a range bar (value against `ref_low`/`ref_high`) and the converted value when `std_unit` differs, patterns with linked value chips, doctor questions with a copy button, and links to the summary, trends and chat. Status always uses icon + text + colour. There is a Simple/Detailed toggle. If the explanation for the current language and level isn't cached yet, it is fetched from `/api/explain` automatically. |
| `#/trends/:key` | **Trends.** A list of analytes with sparklines, plus a Chart.js line for the selected analyte. Values use the standardised units (`std_value`/`std_unit`). The reference band is converted with the factor the backend already applied. A data table sits under the chart. |
| `#/summary/:id` | **Doctor summary.** A one-page A4 print layout for Print / Save as PDF: patient profile, report details, flags, every value with the previous reading, patterns and questions. The print stylesheet hides all app chrome. |
| `#/chat` | **Chat.** Streams `POST /api/chat` (SSE) with `fetch` + `ReadableStream`. Answers render incrementally (safe mini-markdown) and can be stopped. Each finished answer has a speaker button (markdown is stripped before speaking). The microphone button (shown only when `/api/health` reports `transcribe: true` and the browser can record) records with a timer (`0:12 / 1:00`), Stop and Discard; Escape discards. After transcription the text lands in the input with a "check and press Send" note. When the API is unreachable, a note explains that chat needs the live service. |
| `#/profile` | **Profile & data.** Sex, age, pregnant and notes, auto-saved. Lists saved reports, with export JSON, import JSON (merged), remove demo data, and delete all (behind a confirmation dialog). |

The header holds the language switcher and a connection indicator for the live AI service. A short disclaimer bar stays fixed at the bottom of every screen, and the full disclaimer and privacy line are in the footer.

### Where data lives

Everything is kept in `localStorage`, under `lablens.v1` for reports, explanations and profile and `lablens.prefs` for language and detail level. The report being checked is kept in `sessionStorage`. Nothing else leaves the browser except the API calls in the contract.

### Demo mode

**Try demo** works with no backend and no API key. It loads `demo-data.js`:

- three synthetic panels for one fictional person, from Dec 2025 to Nov 2026 (ferritin 34 → 18 → 8.2, hemoglobin falling, vitamin D 14 → 24 → 38 ng/mL after supplementation);
- the first two panels come from a Russian-language form; the third comes from an English form in US units (g/dL, mg/dL), so translation and unit conversion are visible;
- a pre-written explanation in the `/api/explain` response shape for every panel in EN, RU and KK.

The two older panels go straight into history. The latest one opens in **Check values**, where it has one deliberate model disagreement (MCV 77 vs 71) and one value that only one model found. After the user confirms, the results load from the pre-written explanation (no AI call), and trends and the doctor summary work right away. Demo reports carry a "Demo data" label everywhere. They are kept apart from real reports in trends, summary and chat, and can be removed under Profile & data. If `/api/health` can't be reached, the home screen offers demo mode.

### Checks

- `node frontend/check-i18n.mjs` confirms that EN, RU and KK have identical key sets and placeholders.
- Syntax check for each module: `node --input-type=module --check < frontend/<file>.js`.
- Camera and microphone can be exercised without hardware in Chrome with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<clip.wav>` (test-pattern camera, the WAV file as the microphone). `getUserMedia` needs a secure context: `localhost`/`127.0.0.1` count as secure, a LAN IP over plain HTTP does not (the app then falls back to the file picker).
