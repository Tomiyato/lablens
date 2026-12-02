// Thin client for the LabLens backend contract (SPEC.md). Relative URLs only.

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message || code);
    this.code = code;
    this.status = status;
  }
  get isNetwork() { return this.code === 'network'; }
}

async function parseError(res) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  return new ApiError(body?.error || `http_${res.status}`, body?.message || '', res.status);
}

async function request(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('network', '');
  }
  if (!res.ok) throw await parseError(res);
  return res;
}

export async function health(timeoutMs = 5000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch('/api/health', { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) return { ok: false };
    const data = await res.json();
    return { ok: !!data.ok, verifier: data.verifier || 'none', primary: data.primary || 'gemini', transcribe: data.transcribe === true };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /api/extract via XHR so the UI can show real upload progress.
 * onUploaded() fires when the files have been fully sent (models start reading then).
 */
export function extract(files, { signal, onUploaded } = {}) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f, f.name));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/extract');
    xhr.responseType = 'text';
    let uploaded = false;
    const markUploaded = () => { if (!uploaded) { uploaded = true; onUploaded?.(); } };
    xhr.upload.onload = markUploaded;
    xhr.onload = () => {
      markUploaded();
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && body) resolve(body);
      else reject(new ApiError(body?.error || `http_${xhr.status}`, body?.message || '', xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('network', ''));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal) {
      if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(fd);
  });
}

export async function explain(payload, signal) {
  const res = await request('/api/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return res.json();
}

/**
 * POST /api/transcribe: a recorded voice question -> { text }.
 * The server checks the real container from the bytes; the name only helps debugging tools.
 */
export async function transcribe(blob, language, signal) {
  const ext = /ogg/.test(blob.type) ? 'ogg' : /mp4|m4a|aac/.test(blob.type) ? 'm4a' : /wav/.test(blob.type) ? 'wav' : 'webm';
  const fd = new FormData();
  fd.append('audio', blob, `question.${ext}`);
  fd.append('language', language);
  const res = await request('/api/transcribe', { method: 'POST', body: fd, signal });
  return res.json();
}

// Sample reports: GET /api/samples lists names, GET /api/sample/{name} serves one.
// Prefers the sample in the UI language (sample_<lang>.*).
export async function fetchSample(lang = 'en') {
  let names = [];
  try {
    const res = await fetch('/api/samples');
    if (res.ok) names = (await res.json()).samples || [];
  } catch {
    throw new ApiError('network', '');
  }
  if (!names.length) names = [`sample_${lang}.png`, 'sample_en.png'];
  const name = names.find((n) => n.startsWith(`sample_${lang}.`)) || names[0];
  let res;
  try { res = await fetch(`/api/sample/${encodeURIComponent(name)}`); } catch { throw new ApiError('network', ''); }
  if (!res.ok) throw await parseError(res);
  const blob = await res.blob();
  return new File([blob], name, { type: blob.type || guessType(name) });
}

const guessType = (n) => (n.endsWith('.pdf') ? 'application/pdf' : n.endsWith('.png') ? 'image/png' : 'image/jpeg');

/**
 * POST /api/chat and consume the text/event-stream with fetch + ReadableStream.
 * Calls onDelta(text) for every `{"delta": ...}` event. Resolves on `{"done": true}`
 * or end of stream; throws ApiError on `{"error": ...}` events or HTTP errors.
 */
export async function chatStream(payload, onDelta, signal) {
  const res = await request('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.body) throw new ApiError('no_stream', '');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleEvent = (block) => {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) return false;
    let msg;
    try { msg = JSON.parse(data); } catch { return false; }
    if (msg.error) throw new ApiError(msg.error, msg.message || '');
    if (typeof msg.delta === 'string') onDelta(msg.delta);
    return !!msg.done;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.search(/\r?\n\r?\n/)) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx).replace(/^\r?\n\r?\n/, '');
      if (handleEvent(block)) { reader.cancel().catch(() => {}); return; }
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleEvent(buffer);
}
