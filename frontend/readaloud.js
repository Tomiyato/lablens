// Read aloud with the browser's speechSynthesis (no server call).
// Picks a voice for the text's language; Kazakh falls back to a Russian voice
// (with a one-time note) because Kazakh voices are rarely installed. Buttons are
// hidden when speech isn't available or no suitable voice exists.
import { t } from './i18n.js';
import { html, icon, toast } from './dom.js';

const synth = typeof window !== 'undefined' && 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window
  ? window.speechSynthesis : null;
const BCP47 = { en: 'en-GB', ru: 'ru-RU', kk: 'kk-KZ' };
const MAX_CHUNK = 220; // long utterances get cut off in some browsers; queue sentence-sized pieces

let voices = [];
let currentId = null;
let run = 0;            // bumps on every start/stop so stale utterance events are ignored
let kkNoteShown = false;
const listeners = new Set();

const sig = () => voices.map((v) => `${v.name}|${v.lang}`).join(',');
function loadVoices() {
  const before = sig();
  voices = synth ? synth.getVoices() : [];
  if (sig() !== before) listeners.forEach((fn) => fn());
}
if (synth) {
  loadVoices();
  synth.addEventListener?.('voiceschanged', loadVoices);
  window.addEventListener('pagehide', () => stopSpeaking());
}

export const ttsSupported = () => !!synth;
/** Called when the browser's voice list changes (it loads asynchronously in Chrome). */
export const onVoicesChanged = (fn) => listeners.add(fn);

const norm = (l) => String(l || '').toLowerCase().replace(/_/g, '-');
function bestVoice(lang) {
  const list = voices.filter((v) => norm(v.lang) === lang || norm(v.lang).startsWith(`${lang}-`));
  const exact = list.filter((v) => norm(v.lang) === norm(BCP47[lang]));
  const pool = exact.length ? exact : list;
  return pool.find((v) => v.default) || pool.find((v) => v.localService) || pool[0] || null;
}

/** { voice, lang, fallback } to read text written in `lang`, or null when it can't be read well. */
function voiceFor(lang) {
  if (!synth) return null;
  const v = bestVoice(lang);
  if (v) return { voice: v, lang, fallback: false };
  if (lang === 'kk') {
    const ru = bestVoice('ru');
    return ru ? { voice: ru, lang: 'ru', fallback: true } : null;
  }
  // The list may still be loading: let the browser choose by language until it arrives.
  return voices.length ? null : { voice: null, lang, fallback: false };
}

export const canSpeak = (lang) => !!voiceFor(lang);
export const isSpeaking = (id) => currentId === id;

/** Plain text for speech: markdown markers, links and list bullets removed, lines turned into sentences. */
export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-*•+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?!\s)(.+?)[*_](?!\w)/g, '$1$2')
    .replace(/^\s*[-*_]{3,}\s*$/gm, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (/[.!?…:;»"')]$/.test(l) ? l : `${l}.`))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function chunks(text) {
  const sentences = text.match(/[^.!?…]+[.!?…]*\s*/g) || [text];
  const out = [];
  let cur = '';
  for (const s of sentences) {
    if ((cur + s).length > MAX_CHUNK && cur) { out.push(cur.trim()); cur = ''; }
    if (s.length > MAX_CHUNK) {
      // A very long sentence: split at commas or spaces.
      let rest = s;
      while (rest.length > MAX_CHUNK) {
        let cut = rest.lastIndexOf(', ', MAX_CHUNK);
        if (cut < MAX_CHUNK / 2) cut = rest.lastIndexOf(' ', MAX_CHUNK);
        if (cut < 1) cut = MAX_CHUNK;
        out.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      cur = rest;
    } else {
      cur += s;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function stopSpeaking() {
  run++;
  if (synth && (synth.speaking || synth.pending)) synth.cancel();
  if (currentId !== null) { currentId = null; sync(); }
}

function speak(id, text, lang) {
  const pick = voiceFor(lang);
  const parts = chunks(stripMarkdown(text));
  stopSpeaking();
  if (!pick || !parts.length) return;
  if (pick.fallback && !kkNoteShown) { kkNoteShown = true; toast(t('tts.kkFallback')); }
  const mine = ++run;
  currentId = id;
  sync();
  const done = () => { if (mine === run) { currentId = null; sync(); } };
  synth.resume?.(); // Chrome can get stuck in a paused state after a tab switch
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part);
    if (pick.voice) u.voice = pick.voice;
    u.lang = pick.voice?.lang || BCP47[pick.lang];
    u.onerror = (e) => { if (e.error !== 'interrupted' && e.error !== 'canceled' && mine === run) { synth.cancel(); done(); } };
    if (i === parts.length - 1) u.onend = done;
    synth.speak(u);
  });
}

/** Click handler for [data-action="tts"] buttons. */
export function toggleSpeech(el) {
  const { ttsId: id, ttsLang: lang, ttsText: text } = el.dataset;
  if (currentId === id) stopSpeaking();
  else speak(id, text, lang);
}

function inner(on, compact) {
  return html`${icon(on ? 'stop' : 'volume', { size: 16 })}${compact ? '' : html`<span>${on ? t('tts.stop') : t('tts.listen')}</span>`}`;
}

/** Speaker button (empty string when this text can't be read aloud here). */
export function speakButton({ id, text, lang, name, compact = false }) {
  if (!text || !canSpeak(lang)) return '';
  const on = currentId === id;
  return html`<button type="button" class="tts-btn ${compact ? 'tts-compact' : ''} ${on ? 'is-speaking' : ''}" data-action="tts" data-tts-id="${id}" data-tts-lang="${lang}" data-tts-text="${text}" data-tts-name="${name}" aria-label="${on ? t('tts.stopLabel') : t('tts.listenLabel', { name })}" title="${on ? t('tts.stopLabel') : t('tts.listenLabel', { name })}">${inner(on, compact)}</button>`;
}

// Update the buttons in place, so speaking never forces a full re-render (focus stays where it is).
function sync() {
  document.querySelectorAll('[data-action="tts"]').forEach((b) => {
    const on = b.dataset.ttsId === currentId;
    const label = on ? t('tts.stopLabel') : t('tts.listenLabel', { name: b.dataset.ttsName || '' });
    b.setAttribute('aria-label', label);
    b.title = label;
    b.classList.toggle('is-speaking', on);
    b.innerHTML = String(inner(on, b.classList.contains('tts-compact')));
  });
}
