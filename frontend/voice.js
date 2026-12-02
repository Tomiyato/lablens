// Voice questions in the chat composer: record with MediaRecorder (max 60 s),
// send the audio to POST /api/transcribe and put the transcript into the input
// for the person to review. Never sends the question by itself.
// State lives in ctx.S.chat.voice so renderChat() can draw it:
//   { phase: 'idle' | 'starting' | 'recording' | 'transcribing', started, error, note }
import { t, getLang } from './i18n.js';
import { transcribe } from './api.js';

export const MAX_SECONDS = 60;
const MIN_MS = 700;
// Ask for what the server (and Gemini) accept; the browser picks the first it can record.
const TYPES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm', 'audio/ogg'];

let rec = null;   // { recorder, stream, chunks, discard, tick, limit }
let ctl = null;   // AbortController of the transcription request

export const newVoiceState = () => ({ phase: 'idle', started: 0, error: '', note: '' });

/** Recording is possible here (secure context + getUserMedia + MediaRecorder). */
export function canRecord() {
  return !!(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
}

const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
export const voiceTimerText = (started) => `${fmt(Math.min(MAX_SECONDS, Math.floor((Date.now() - started) / 1000)))} / ${fmt(MAX_SECONDS)}`;

function updateTimer(v) {
  const el = document.querySelector('[data-voice-timer]');
  if (el) el.textContent = voiceTimerText(v.started);
}

function micError(e) {
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError': case 'PermissionDeniedError': return t('voice.err.denied');
    case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError': return t('voice.err.noMic');
    case 'NotReadableError': case 'TrackStartError': case 'AbortError': return t('voice.err.micBusy');
    default: return t('voice.err.failed');
  }
}

function apiError(e) {
  switch (e?.code) {
    case 'network': return t('err.network');
    case 'no_speech': return t('voice.err.noSpeech');
    case 'rate_limited': return t('voice.err.rateLimited');
    case 'not_configured': return t('voice.err.unavailable');
    case 'file_too_large': case 'incomplete': return t('voice.err.tooLong');
    default: return t('voice.err.failed');
  }
}

const onChat = () => /^#\/?chat/.test(location.hash);

function focusLater(sel) {
  requestAnimationFrame(() => document.querySelector(sel)?.focus());
}

export async function startRecording(ctx) {
  const v = ctx.S.chat.voice;
  if (v.phase !== 'idle' || !canRecord()) return;
  Object.assign(v, { phase: 'starting', error: '', note: '' });
  ctx.render();
  focusLater('#voice-cancel');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e) {
    if (v.phase !== 'starting') return;
    Object.assign(v, { phase: 'idle', error: micError(e) });
    if (onChat()) { ctx.render(); focusLater('#voice-start'); }
    return;
  }
  if (v.phase !== 'starting') { stream.getTracks().forEach((tr) => tr.stop()); return; } // cancelled meanwhile
  const mimeType = TYPES.find((m) => window.MediaRecorder.isTypeSupported?.(m)) || '';
  let recorder;
  try {
    recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32000 } : undefined);
  } catch {
    stream.getTracks().forEach((tr) => tr.stop());
    Object.assign(v, { phase: 'idle', error: t('voice.err.failed') });
    ctx.render();
    return;
  }
  const r = { recorder, stream, chunks: [], discard: false, tick: 0, limit: 0 };
  rec = r;
  recorder.ondataavailable = (e) => { if (e.data?.size) r.chunks.push(e.data); };
  recorder.onstop = () => finish(ctx, r);
  recorder.onerror = () => { r.failed = true; if (recorder.state !== 'inactive') recorder.stop(); };
  recorder.start();
  Object.assign(v, { phase: 'recording', started: Date.now() });
  r.tick = setInterval(() => updateTimer(v), 250);
  r.limit = setTimeout(() => stopRecording(), MAX_SECONDS * 1000);
  ctx.render();
  focusLater('#voice-stop');
}

/** Stop and transcribe. */
export function stopRecording() {
  if (rec?.recorder.state === 'recording') rec.recorder.stop();
}

/** Discard the recording, or abort the transcription. Safe to call any time (navigation, language change). */
export function cancelVoice(ctx, { quiet = false } = {}) {
  const v = ctx.S.chat.voice;
  if (rec) {
    rec.discard = true;
    if (rec.recorder.state !== 'inactive') rec.recorder.stop();
  }
  ctl?.abort();
  if (v.phase !== 'idle') {
    v.phase = 'idle';
    if (!quiet && onChat()) { ctx.render(); focusLater('#voice-start'); }
  }
}

async function finish(ctx, r) {
  clearInterval(r.tick);
  clearTimeout(r.limit);
  r.stream.getTracks().forEach((tr) => tr.stop());
  if (rec === r) rec = null;
  const v = ctx.S.chat.voice;
  if (r.discard) return;
  const elapsed = Date.now() - v.started;
  const blob = new Blob(r.chunks, { type: r.recorder.mimeType || r.chunks[0]?.type || 'audio/webm' });
  if (r.failed || !blob.size) {
    Object.assign(v, { phase: 'idle', error: t('voice.err.failed') });
    if (onChat()) { ctx.render(); focusLater('#voice-start'); }
    return;
  }
  if (elapsed < MIN_MS || blob.size < 600) {
    Object.assign(v, { phase: 'idle', error: t('voice.err.short') });
    if (onChat()) { ctx.render(); focusLater('#voice-start'); }
    return;
  }
  Object.assign(v, { phase: 'transcribing', started: Date.now() });
  if (onChat()) { ctx.render(); focusLater('#voice-cancel'); }
  const mine = new AbortController();
  ctl = mine;
  try {
    const { text } = await transcribe(blob, getLang(), mine.signal);
    if (v.phase !== 'transcribing') return;
    const draft = (ctx.S.chat.draft || '').trimEnd();
    ctx.S.chat.draft = draft ? `${draft} ${text}` : text;
    Object.assign(v, { phase: 'idle', note: t('voice.review') });
    if (!onChat()) return;
    ctx.render();
    requestAnimationFrame(() => {
      const input = document.getElementById('chat-input');
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  } catch (e) {
    if (e.name === 'AbortError' || v.phase !== 'transcribing') return;
    Object.assign(v, { phase: 'idle', error: apiError(e) });
    if (onChat()) { ctx.render(); focusLater('#voice-start'); }
  } finally {
    if (ctl === mine) ctl = null;
  }
}
