// Chat screen: streams POST /api/chat (SSE) and renders the answer incrementally.
// Voice questions (voice.js) fill the input; answers can be read aloud (readaloud.js).
import { t, getLang } from './i18n.js';
import { html, raw, icon, mdLite } from './dom.js';
import { cleanPanel } from './model.js';
import { chatStream } from './api.js';
import * as store from './storage.js';
import { canRecord, startRecording, stopRecording, cancelVoice, voiceTimerText } from './voice.js';
import { speakButton, stopSpeaking } from './readaloud.js';

function bubble(m, i) {
  const body = m.content ? mdLite(m.content) : '';
  const user = m.role === 'user';
  const listen = !user && !m.pending && m.content
    ? speakButton({ id: `msg-${i}`, text: m.content, lang: m.lang || getLang(), name: t('tts.answer'), compact: true }) : '';
  return html`
  <div class="msg ${user ? 'msg-user' : 'msg-assistant'}" id="msg-${i}">
    <div class="msg-who">${user ? icon('user', { size: 14 }) : icon('logo', { size: 14 })}<span>${user ? t('chat.you') : t('chat.assistant')}</span>${listen}</div>
    <div class="msg-body" ${raw(m.pending ? 'aria-busy="true"' : '')}>${raw(body)}${m.pending && !m.content ? html`<span class="typing" aria-label="${t('chat.thinking')}"><i></i><i></i><i></i></span>` : ''}${m.pending && m.content ? raw('<span class="caret" aria-hidden="true"></span>') : ''}</div>
    ${m.error ? html`<p class="msg-error" role="alert">${icon('alertCircle', { size: 14 })}${m.error}</p>` : ''}
  </div>`;
}

export function renderChat(ctx) {
  const { S } = ctx;
  const recs = ctx.scopedRecords();
  const offline = S.health.status === 'down';
  const noPanels = !recs.length;
  const disabled = offline;
  const msgs = S.chat.messages;
  const voice = S.chat.voice;
  const mic = !disabled && S.health.transcribe && canRecord();

  return html`
  <header class="page-head">
    <div>
      <h1>${t('chat.title')}</h1>
      <p class="lead">${t('chat.lead')}</p>
    </div>
    ${msgs.length ? html`<button type="button" class="btn btn-ghost" data-action="chat-clear" ${raw(S.chat.streaming ? 'disabled' : '')}>${icon('trash', { size: 18 })}${t('chat.clear')}</button>` : ''}
  </header>

  ${offline ? html`<div class="callout callout-warn" role="status">${icon('alert', { size: 20 })}
    <div><p>${t('chat.offline')}</p>${!recs.length ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="try-demo">${icon('flask', { size: 16 })}${t('home.demo')}</button>` : ''}</div></div>` : ''}
  ${!offline && noPanels ? html`<div class="callout callout-info" role="status">${icon('info', { size: 20 })}<p>${t('chat.noPanels')}</p></div>` : ''}
  ${recs.some((r) => r.demo) ? html`<p class="tag tag-demo tag-block">${icon('flask', { size: 14 })}${t('demo.badge')}</p>` : ''}

  <section class="card chat-card">
    <div class="chat-log" id="chat-log" role="log" aria-label="${t('chat.log')}" aria-live="polite">
      ${msgs.length ? msgs.map(bubble) : html`
        <div class="chat-empty">
          <div class="empty-art" aria-hidden="true">${icon('chat', { size: 32 })}</div>
          <p class="list-title">${t('chat.suggestions')}</p>
          <div class="suggestions">
            ${[1, 2, 3].map((n) => html`<button type="button" class="chip-btn chip-lg" data-action="chat-suggest" data-text="${t(`chat.suggest.${n}`)}" ${raw(disabled ? 'disabled' : '')}>${t(`chat.suggest.${n}`)}</button>`)}
          </div>
        </div>`}
    </div>
    <form class="composer" data-submit="chat-send">
      ${voice.phase === 'idle' ? html`
        <label for="chat-input" class="visually-hidden">${t('chat.inputLabel')}</label>
        <textarea id="chat-input" rows="1" placeholder="${t('chat.placeholder')}" ${raw(disabled ? 'disabled' : '')}></textarea>
        ${mic ? html`<button type="button" class="btn btn-secondary composer-btn composer-mic" id="voice-start" data-action="voice-start" aria-label="${t('voice.record')}" title="${t('voice.record')}">${icon('mic', { size: 18 })}</button>` : ''}
        ${S.chat.streaming
          ? html`<button type="button" class="btn btn-secondary composer-btn" data-action="chat-stop" id="chat-stop">${icon('stop', { size: 18 })}<span class="hide-sm">${t('chat.stop')}</span></button>`
          : html`<button type="submit" class="btn btn-primary composer-btn" id="chat-send" ${raw(disabled ? 'disabled' : '')}>${icon('send', { size: 18 })}<span class="hide-sm">${t('chat.send')}</span></button>`}`
      : voiceBar(voice)}
    </form>
    ${voice.error ? html`<p class="voice-msg voice-error" role="alert">${icon('alertCircle', { size: 14 })}<span>${voice.error}</span></p>` : ''}
    ${voice.note && voice.phase === 'idle' ? html`<p class="voice-msg" role="status">${icon('edit', { size: 14 })}<span>${voice.note}</span></p>` : ''}
    <p class="muted small chat-note">${icon('lock', { size: 13 })}${t('chat.notSaved')}</p>
  </section>`;
}

// Recording / transcribing replaces the input row (the draft is kept in S.chat.draft).
function voiceBar(v) {
  if (v.phase === 'recording') {
    return html`
      <div class="voice-bar is-recording">
        <span class="rec-dot" aria-hidden="true"></span>
        <span class="voice-label" role="status">${t('voice.recording')}</span>
        <span class="voice-timer" data-voice-timer aria-hidden="true">${voiceTimerText(v.started)}</span>
        <span class="visually-hidden">${t('voice.limit')}</span>
      </div>
      <button type="button" class="btn btn-ghost composer-btn" id="voice-cancel" data-action="voice-cancel" aria-label="${t('voice.discard')}" title="${t('voice.discard')}">${icon('trash', { size: 18 })}</button>
      <button type="button" class="btn btn-primary composer-btn" id="voice-stop" data-action="voice-stop" aria-label="${t('voice.stopLabel')}">${icon('stop', { size: 18 })}<span class="hide-sm">${t('voice.stop')}</span></button>`;
  }
  const label = v.phase === 'starting' ? t('voice.starting') : t('voice.transcribing');
  return html`
    <div class="voice-bar"><span class="spinner" aria-hidden="true"></span><span role="status">${label}</span></div>
    <button type="button" class="btn btn-ghost composer-btn" id="voice-cancel" data-action="voice-cancel">${t('common.cancel')}</button>`;
}

function scrollLog(force = false) {
  const log = document.getElementById('chat-log');
  if (!log) return;
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 120;
  if (force || near) log.scrollTop = log.scrollHeight;
}

export function mountChat(ctx) {
  const input = document.getElementById('chat-input');
  scrollLog(true);
  if (!input) return;
  if (ctx.S.chat.draft) { input.value = ctx.S.chat.draft; }
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; };
  grow();
  input.addEventListener('input', () => { ctx.S.chat.draft = input.value; grow(); });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      input.form.requestSubmit ? input.form.requestSubmit() : input.form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });
}

function updateBubble(i, m) {
  const el = document.getElementById(`msg-${i}`);
  if (!el) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = String(bubble(m, i));
  el.replaceWith(tmp.firstElementChild);
  scrollLog();
}

function trimHistory(msgs) {
  let out = msgs.slice(-40);
  while (out.length > 1 && out[0].role !== 'user') out = out.slice(1);
  return out;
}

async function send(ctx, text) {
  const { S } = ctx;
  const q = (text || '').trim();
  if (!q || S.chat.streaming || S.health.status === 'down') return;
  S.chat.messages.push({ role: 'user', content: q });
  const asst = { role: 'assistant', content: '', pending: true, lang: getLang() };
  S.chat.messages.push(asst);
  const idx = S.chat.messages.length - 1;
  S.chat.streaming = true;
  S.chat.draft = '';
  S.chat.voice.note = '';
  S.chat.voice.error = '';
  const ctl = new AbortController();
  S.chat.ctl = ctl;
  ctx.render();
  document.getElementById('chat-input')?.focus();

  const payload = {
    // Backend accepts up to 60 messages; keep the most recent 40, starting with a user turn.
    messages: trimHistory(S.chat.messages.slice(0, -1).filter((m) => m.content && !m.error).map(({ role, content }) => ({ role, content: content.slice(0, 8000) }))),
    panels: ctx.scopedRecords().slice(0, 10).map((r) => cleanPanel(r.panel)),
    profile: store.getProfile(),
    language: getLang(),
  };
  try {
    await chatStream(payload, (delta) => { asst.content += delta; updateBubble(idx, asst); }, ctl.signal);
  } catch (e) {
    if (e.name !== 'AbortError') asst.error = e.code === 'network' ? t('err.network') : (e.message || t('chat.error'));
  }
  asst.pending = false;
  if (!asst.content && !asst.error) S.chat.messages.splice(idx, 1);
  S.chat.streaming = false;
  S.chat.ctl = null;
  const focusInput = document.activeElement?.id === 'chat-input' || document.activeElement?.id === 'chat-stop';
  ctx.render();
  if (focusInput) document.getElementById('chat-input')?.focus();
}

export function chatActions(ctx) {
  return {
    'chat-send': () => {
      const input = document.getElementById('chat-input');
      if (input) send(ctx, input.value);
    },
    'chat-suggest': (el) => send(ctx, el.dataset.text),
    'chat-stop': () => ctx.S.chat.ctl?.abort(),
    'chat-clear': () => { stopSpeaking(); ctx.S.chat.messages = []; ctx.render(); document.getElementById('chat-input')?.focus(); },
    'voice-start': () => startRecording(ctx),
    'voice-stop': () => stopRecording(),
    'voice-cancel': () => cancelVoice(ctx),
  };
}
