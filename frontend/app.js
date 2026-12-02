// LabLens frontend: router, state and screens. Plain ES modules, no build step.
import { t, getLang, setLang, initLang, onLangChange, locale, LANGS, LANG_SHORT, LANG_NAMES } from './i18n.js';
import * as store from './storage.js';
import * as api from './api.js';
import { html, raw, icon, STATUS_ICON, toast, confirmDialog } from './dom.js';
import {
  displayName, fmtNum, fmtDate, langName, isNum, applyEdit, cleanPanel, needsCheck,
  statusOf, rangeGeometry, showConverted, stdFactor,
} from './model.js';
import { DEMO_PANELS, DEMO_EXPLANATIONS, DEMO_PROFILE } from './demo-data.js';
import { renderTrends, mountTrends, destroyTrends } from './trends.js';
import { renderChat, mountChat, chatActions } from './chat.js';
import { openCamera, cameraBlocker } from './camera.js';
import { speakButton, toggleSpeech, stopSpeaking, onVoicesChanged } from './readaloud.js';
import { cancelVoice, newVoiceState } from './voice.js';

// ---------------------------------------------------------------- state

const S = {
  health: { status: 'checking', verifier: 'none', primary: 'gemini', transcribe: false },
  files: [],            // File[] waiting to be read
  fileError: '',
  fileNote: '',         // e.g. why the in-app camera fell back to the file picker
  job: null,            // extract job { phase, started, ctl, error }
  draft: loadDraft(),   // { panel, demo } being checked
  explain: {},          // `${recId}:${lang}:${level}` -> { status, started, ctl, error }
  demoLoadingUntil: 0,
  filter: 'all',
  level: store.getPref('level', 'simple'),
  scope: null,          // 'demo' | 'real' — which records trends/chat/summary look at
  lastRecordId: null,
  trendKey: null,
  chat: { messages: [], streaming: false, ctl: null, error: null, voice: newVoiceState() },
};

const ctx = {
  S,
  render: (opts) => render(opts),
  navigate,
  scopedRecords,
};

function loadDraft() {
  try { return JSON.parse(sessionStorage.getItem('lablens.draft') || 'null'); } catch { return null; }
}
function saveDraft() {
  try {
    if (S.draft) sessionStorage.setItem('lablens.draft', JSON.stringify(S.draft));
    else sessionStorage.removeItem('lablens.draft');
  } catch { /* ignore */ }
}

const clone = (o) => JSON.parse(JSON.stringify(o));
const demoExplanations = (i) => Object.fromEntries(Object.entries(DEMO_EXPLANATIONS[i]).map(([l, e]) => [`${l}:simple`, e]));

function currentScope() {
  if (S.scope) return S.scope;
  const recs = store.listRecords();
  return recs.some((r) => !r.demo) ? 'real' : 'demo';
}
function scopedRecords() {
  const demo = currentScope() === 'demo';
  return store.listRecords().filter((r) => !!r.demo === demo);
}

// ---------------------------------------------------------------- routing

function parseRoute() {
  const parts = (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean);
  return { name: parts[0] || 'home', arg: parts[1] ? decodeURIComponent(parts[1]) : null };
}

function navigate(hash) {
  if (location.hash === hash) render({ routeChange: true });
  else location.hash = hash;
}

const NAV = [
  ['home', '#/', 'home', 'nav.home'],
  ['results', '#/results', 'results', 'nav.results'],
  ['trends', '#/trends', 'trends', 'nav.trends'],
  ['summary', '#/summary', 'summary', 'nav.summary'],
  ['chat', '#/chat', 'chat', 'nav.chat'],
  ['profile', '#/profile', 'user', 'nav.profile'],
];

// ---------------------------------------------------------------- render

function render({ routeChange = false } = {}) {
  const route = parseRoute();
  const main = document.getElementById('main');
  const focusedId = !routeChange ? document.activeElement?.id : null;
  destroyTrends();

  let view;
  switch (route.name) {
    case 'reading': view = viewReading(); break;
    case 'check': view = viewCheck(); break;
    case 'results': view = viewResults(route.arg); break;
    case 'trends': view = renderTrends(ctx, route.arg); break;
    case 'summary': view = viewSummary(route.arg); break;
    case 'chat': view = renderChat(ctx); break;
    case 'profile': view = viewProfile(); break;
    default: view = viewHome();
  }
  main.innerHTML = String(view);
  renderChrome(route);

  if (route.name === 'trends') mountTrends(ctx);
  if (route.name === 'chat') mountChat(ctx);

  if (routeChange) {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const h1 = main.querySelector('h1');
    if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  } else if (focusedId) {
    document.getElementById(focusedId)?.focus({ preventScroll: true });
  }
  tickElapsed();
}

function renderChrome(route) {
  document.title = `LabLens — ${t('app.tagline')}`;
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });

  const nav = document.getElementById('nav-list');
  const active = route.name === 'check' || route.name === 'reading' ? 'home' : route.name;
  nav.innerHTML = NAV.map(([name, href, ic, key]) => String(html`
    <li><a href="${href}" class="nav-link" ${raw(active === name ? 'aria-current="page"' : '')}>${icon(ic, { size: 18 })}<span>${t(key)}</span></a></li>`)).join('');

  const langs = document.getElementById('lang-switch');
  langs.innerHTML = LANGS.map((l) => String(html`
    <button type="button" class="lang-btn" data-action="lang" data-lang="${l}" aria-pressed="${l === getLang()}" lang="${l}" title="${LANG_NAMES[l]}" aria-label="${LANG_NAMES[l]}">${LANG_SHORT[l]}</button>`)).join('');

  const conn = document.getElementById('conn');
  const st = S.health.status;
  conn.className = `conn conn-${st}`;
  conn.innerHTML = String(html`<span class="conn-dot" aria-hidden="true"></span><span>${t(`conn.${st}`)}</span>`);
}

function tickElapsed() {
  document.querySelectorAll('[data-since]').forEach((el) => {
    const s = Math.max(0, Math.round((Date.now() - Number(el.dataset.since)) / 1000));
    el.textContent = t('load.elapsed', { s });
  });
}
setInterval(tickElapsed, 1000);

// ---------------------------------------------------------------- shared bits

const pill = (st) => html`<span class="pill s-${st}">${icon(STATUS_ICON[st] || 'minus', { size: 14 })}<span>${t(`status.${st}`)}</span></span>`;

const VERIFY = {
  agree: ['checks', 'verify.agree', 'ok'],
  mismatch: ['alert', 'verify.mismatch', 'warn'],
  missing_in_verifier: ['help', 'verify.missing', 'info'],
  unverified: ['minus', 'verify.unverified', 'muted'],
};
const verifyBadge = (st) => {
  const [ic, key, tone] = VERIFY[st] || VERIFY.unverified;
  return html`<span class="vbadge v-${tone}">${icon(ic, { size: 14 })}<span>${t(key)}</span></span>`;
};

function fmtVal(r) {
  if (!isNum(r.value)) return r.value_text || '—';
  const dec = Math.min(4, (String(r.value_text || '').split(/[.,]/)[1] || '').replace(/\D.*$/, '').length);
  return new Intl.NumberFormat(locale(), { minimumFractionDigits: dec, maximumFractionDigits: dec }).format(r.value);
}

function refText(r) {
  if (r.ref_text) return r.ref_text;
  if (isNum(r.ref_low) && isNum(r.ref_high)) return `${fmtNum(r.ref_low)}–${fmtNum(r.ref_high)}`;
  if (isNum(r.ref_high)) return `< ${fmtNum(r.ref_high)}`;
  if (isNum(r.ref_low)) return `> ${fmtNum(r.ref_low)}`;
  return '';
}

const demoBanner = () => html`
  <div class="demo-banner" role="note">
    ${icon('flask', { size: 18 })}
    <p><strong>${t('demo.badge')}.</strong> ${t('demo.banner')}</p>
    <button type="button" class="btn btn-ghost btn-sm" data-action="remove-demo">${t('demo.exit')}</button>
  </div>`;

function errorCard(err, { retry = 'retry-job', back = true, demo = false } = {}) {
  const msg = err?.code === 'network' ? t('err.network') : (err?.message || t('err.generic'));
  return html`
    <div class="card error-card" role="alert">
      <div class="error-icon">${icon('alertCircle', { size: 28 })}</div>
      <h2>${t('err.title')}</h2>
      <p>${msg}</p>
      <div class="btn-row">
        ${retry ? html`<button type="button" class="btn btn-primary" data-action="${retry}">${icon('refresh', { size: 18 })}${t('err.retry')}</button>` : ''}
        ${demo ? html`<button type="button" class="btn btn-secondary" data-action="try-demo">${icon('flask', { size: 18 })}${t('err.useDemo')}</button>` : ''}
        ${back ? html`<a class="btn btn-ghost" href="#/">${t('err.back')}</a>` : ''}
      </div>
    </div>`;
}

const emptyState = (title, body) => html`
  <div class="card empty">
    <div class="empty-art" aria-hidden="true">${icon('results', { size: 36 })}</div>
    <h2>${title}</h2>
    <p>${body}</p>
    <div class="btn-row center">
      <a class="btn btn-primary" href="#/">${icon('upload', { size: 18 })}${t('home.choose')}</a>
      <button type="button" class="btn btn-secondary" data-action="try-demo">${icon('flask', { size: 18 })}${t('home.demo')}</button>
    </div>
  </div>`;

// ---------------------------------------------------------------- Home

function viewHome() {
  const latest = store.latestRecord();
  const offline = S.health.status === 'down';
  return html`
  <section class="hero">
    <div class="hero-copy">
      <p class="eyebrow">${icon('sparkles', { size: 16 })}${t('home.eyebrow')}</p>
      <h1>${t('home.title')}</h1>
      <p class="lead">${t('home.lead')}</p>
      <ul class="feature-list">
        <li>${icon('compare', { size: 18 })}<span>${t('home.feat.verify')}</span></li>
        <li>${icon('shield', { size: 18 })}<span>${t('home.feat.flags')}</span></li>
        <li>${icon('lock', { size: 18 })}<span>${t('home.feat.local')}</span></li>
      </ul>
      ${heroPreview()}
    </div>

    <div class="upload-card card">
      ${offline ? html`
        <div class="callout callout-warn" role="status">
          ${icon('alert', { size: 20 })}
          <div><strong>${t('home.offline.title')}</strong><p>${t('home.offline.body')}</p></div>
        </div>` : ''}

      <div class="dropzone" id="dropzone" role="button" tabindex="0" aria-label="${t('home.drop.label')}" data-action="pick-files">
        <div class="dz-icon" aria-hidden="true">${icon('upload', { size: 28 })}</div>
        <p class="dz-title">${t('home.drop.title')}</p>
        <p class="dz-hint">${t('home.drop.hint')}</p>
        <p class="dz-active" aria-hidden="true">${t('home.drop.active')}</p>
      </div>
      <input type="file" id="file-input" class="visually-hidden" tabindex="-1" aria-hidden="true" multiple
        accept="image/jpeg,image/png,image/webp,application/pdf,.heic,.heif" data-change="files">
      <input type="file" id="camera-input" class="visually-hidden" tabindex="-1" aria-hidden="true"
        accept="image/*" capture="environment" data-change="files">

      <div class="btn-row upload-actions">
        <button type="button" class="btn btn-secondary" id="btn-choose" data-action="pick-files">${icon('file', { size: 18 })}${t('home.choose')}</button>
        <button type="button" class="btn btn-secondary" id="btn-camera" data-action="take-photo">${icon('camera', { size: 18 })}${t('home.camera')}</button>
      </div>

      ${S.fileNote ? html`<p class="field-note" role="status">${icon('info', { size: 16 })}${S.fileNote}</p>` : ''}
      ${S.fileError ? html`<p class="field-error" role="alert">${icon('alertCircle', { size: 16 })}${S.fileError}</p>` : ''}

      ${S.files.length ? html`
        <div class="file-list" aria-label="${t('home.files.title')}">
          <p class="file-list-title">${t('home.files.title')}</p>
          <ul>
            ${S.files.map((f, i) => html`
              <li class="file-item">
                ${f.type.startsWith('image/') ? html`<img src="${f._url}" alt="" class="file-thumb">` : html`<span class="file-thumb file-thumb-pdf">${icon('file', { size: 22 })}</span>`}
                <span class="file-meta"><span class="file-name">${f.name}</span><span class="file-size">${(f.size / 1048576).toFixed(1)} MB</span></span>
                <button type="button" class="icon-btn" id="rm-file-${i}" data-action="remove-file" data-index="${i}" aria-label="${t('home.files.remove', { name: f.name })}">${icon('x', { size: 18 })}</button>
              </li>`)}
          </ul>
          <div class="btn-row">
            <button type="button" class="btn btn-primary btn-lg" id="btn-analyze" data-action="analyze">${icon('scan', { size: 20 })}${t('home.analyze')}</button>
            <button type="button" class="btn btn-ghost" data-action="clear-files">${t('home.clear')}</button>
          </div>
        </div>` : ''}

      <div class="divider"><span>${t('home.or')}</span></div>

      <div class="demo-row">
        <button type="button" class="btn ${offline ? 'btn-primary' : 'btn-soft'} btn-lg" id="btn-demo" data-action="try-demo">${icon('flask', { size: 20 })}${t('home.demo')}</button>
        ${S.health.status === 'ok' ? html`<button type="button" class="btn btn-ghost" id="btn-sample" data-action="try-sample">${icon('file', { size: 18 })}${t('home.sample')}</button>` : ''}
      </div>
      <p class="demo-hint">${t('home.demo.hint')}</p>
    </div>
  </section>

  ${latest ? html`
    <section class="card continue-card" aria-labelledby="continue-title">
      <div>
        <h2 id="continue-title">${t('home.continue.title')}</h2>
        <p class="muted">${latest.panel.lab_name || ''}${latest.panel.lab_name ? ' · ' : ''}${latest.panel.collected_date ? fmtDate(latest.panel.collected_date) : ''}
          ${latest.demo ? html`<span class="tag tag-demo">${t('demo.badge')}</span>` : ''}</p>
        <div class="mini-stats">${miniStats(latest.panel)}</div>
      </div>
      <a class="btn btn-primary" href="#/results/${latest.id}">${t('home.continue.open')}${icon('arrowRight', { size: 18 })}</a>
    </section>` : ''}

  <section class="how" aria-labelledby="how-title">
    <h2 id="how-title">${t('home.how.title')}</h2>
    <ol class="how-steps">
      ${[['upload', 1], ['checks', 2], ['sparkles', 3], ['stethoscope', 4]].map(([ic, n]) => html`
        <li class="how-step">
          <span class="how-num" aria-hidden="true">${icon(ic, { size: 20 })}</span>
          <h3>${t(`home.how.${n}`)}</h3>
          <p>${t(`home.how.${n}b`)}</p>
        </li>`)}
    </ol>
  </section>

  <section class="privacy card" aria-labelledby="privacy-title">
    <span class="privacy-icon" aria-hidden="true">${icon('lock', { size: 22 })}</span>
    <div>
      <h2 id="privacy-title">${t('home.privacy.title')}</h2>
      <p>${t('home.privacy.body')}</p>
      <p class="privacy-ai">${t('home.privacy.ai')}</p>
    </div>
  </section>`;
}

// Decorative preview of a result card (desktop only, hidden from screen readers).
function heroPreview() {
  const r = { id: 'pv', key: 'ferritin', name: 'Ferritin', value: 8.2, value_text: '8.2', unit: 'ng/mL', ref_low: 15, ref_high: 150, ref_text: '15–150', flag: 'low' };
  const g = rangeGeometry(r.value, r.ref_low, r.ref_high);
  return html`
  <div class="hero-preview" aria-hidden="true">
    <div class="vcard vs-low">
      <header class="vcard-head"><h3>${displayName(r)}</h3>${pill('low')}</header>
      <p class="vcard-value"><span class="num">${fmtVal(r)}</span> <span class="unit">ng/mL</span></p>
      <div class="rbar"><div class="rbar-track"><div class="rbar-band" style="left:${g.bandStart}%;width:${g.bandEnd - g.bandStart}%"></div><div class="rbar-marker s-low" style="left:${g.marker}%"></div></div>
        <div class="rbar-labels"><span style="left:${g.bandStart}%">15</span><span style="left:${g.bandEnd}%">150</span></div></div>
    </div>
    <div class="hero-preview-q">${icon('help', { size: 16 })}<span>${t('results.patterns.ask')}</span></div>
  </div>`;
}

function miniStats(panel) {
  const out = panel.results.filter((r) => r.flag === 'low' || r.flag === 'high').length;
  const ok = panel.results.filter((r) => r.flag === 'normal').length;
  return html`
    ${out ? html`<span class="pill s-high">${icon('alert', { size: 14 })}<span>${t('results.filter.out')}: ${out}</span></span>` : ''}
    <span class="pill s-normal">${icon('check', { size: 14 })}<span>${t('results.filter.normal')}: ${ok}</span></span>`;
}

// File intake ------------------------------------------------------------

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX = 10 * 1024 * 1024;

function addFiles(list) {
  S.fileError = '';
  S.fileNote = '';
  const incoming = [...list];
  for (const f of incoming) {
    const name = f.name || 'file';
    const lower = name.toLowerCase();
    if (/heic|heif/.test(f.type) || /\.(heic|heif)$/.test(lower)) { S.fileError = t('err.heic'); continue; }
    const isPdf = f.type === 'application/pdf' || lower.endsWith('.pdf');
    if (!isPdf && !IMAGE_TYPES.includes(f.type)) { S.fileError = t('err.type', { name }); continue; }
    if (isPdf && f.size > MAX) { S.fileError = t('err.size', { name }); continue; }
    const hasPdf = S.files.some((x) => x.type === 'application/pdf');
    if ((isPdf && S.files.length) || (!isPdf && hasPdf)) { S.fileError = t('err.pdfMix'); continue; }
    if (S.files.filter((x) => x.type !== 'application/pdf').length >= 5) { S.fileError = t('err.tooMany'); continue; }
    const file = isPdf && f.type !== 'application/pdf' ? new File([f], name, { type: 'application/pdf' }) : f;
    if (!isPdf) file._url = URL.createObjectURL(file);
    S.files.push(file);
  }
  render();
  if (S.files.length) document.getElementById('btn-analyze')?.focus();
}

// In-app camera (webcam or phone camera). Falls back to the file picker, or on
// touch devices to the phone's camera app, when the camera can't run here.
const isTouch = () => matchMedia('(pointer: coarse)').matches;

function takePhoto() {
  if (S.files.some((x) => x.type === 'application/pdf')) { S.fileError = t('err.pdfMix'); render(); return; }
  const slots = 5 - S.files.length;
  if (slots <= 0) { S.fileError = t('err.tooMany'); render(); return; }
  const fallbackInput = () => document.getElementById(isTouch() ? 'camera-input' : 'file-input');
  const blocker = cameraBlocker();
  if (blocker) {
    // Render first, then click the fresh input: still inside the click, so the picker may open.
    S.fileError = '';
    S.fileNote = t(`camera.err.${blocker}`);
    render();
    fallbackInput()?.click();
    return;
  }
  S.fileNote = '';
  openCamera({
    max: slots,
    onDone: (files) => addFiles(files),
    onPickFiles: () => document.getElementById('file-input')?.click(),
    onPhoneApp: () => document.getElementById('camera-input')?.click(),
  });
}

// Big phone photos: downscale to keep uploads fast and under the 10 MB limit.
async function prepareImage(f) {
  if (!f.type.startsWith('image/') || f.size < 3.5 * 1024 * 1024 || !window.createImageBitmap) return f;
  try {
    const bmp = await createImageBitmap(f);
    const scale = Math.min(1, 2600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    if (!blob) return f;
    return new File([blob], f.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return f;
  }
}

async function startExtract() {
  if (!S.files.length) return;
  const ctl = new AbortController();
  S.job = { phase: 'upload', started: Date.now(), ctl, error: null };
  navigate('#/reading');
  try {
    const files = await Promise.all(S.files.map(prepareImage));
    const tooBig = files.find((f) => f.size > MAX);
    if (tooBig) throw new api.ApiError('too_large', t('err.size', { name: tooBig.name }));
    const panel = await api.extract(files, {
      signal: ctl.signal,
      onUploaded: () => { if (S.job) { S.job.phase = 'reading'; if (parseRoute().name === 'reading') render(); } },
    });
    if (!panel || !Array.isArray(panel.results) || !panel.results.length) throw new api.ApiError('no_results', t('err.noResults'));
    S.files.forEach((f) => f._url && URL.revokeObjectURL(f._url));
    S.files = [];
    S.job = null;
    S.draft = { panel, demo: false };
    saveDraft();
    navigate('#/check');
  } catch (e) {
    if (e.name === 'AbortError') { S.job = null; navigate('#/'); return; }
    S.job = { ...S.job, phase: 'error', error: e };
    if (parseRoute().name === 'reading') render();
  }
}

// ---------------------------------------------------------------- Reading (extract loading)

function stepItem(state, label) {
  const ic = state === 'done' ? icon('check', { size: 16 }) : state === 'active' ? raw('<span class="spinner" aria-hidden="true"></span>') : raw('<span class="dot" aria-hidden="true"></span>');
  return html`<li class="step step-${state}"><span class="step-icon">${ic}</span><span>${label}</span></li>`;
}

function verifierLabel() {
  const { verifier, primary } = S.health;
  return verifier === 'gemini' && primary === 'gemini' ? t('load.verifierGemini') : t('load.verifier');
}

function viewReading() {
  const job = S.job;
  if (!job) return emptyState(t('results.none.title'), t('results.none.body'));
  if (job.phase === 'error') {
    return html`<div class="narrow"><h1 class="visually-hidden">${t('load.extract.title')}</h1>
      ${errorCard(job.error, { demo: job.error?.code === 'network' || S.health.status !== 'ok' })}</div>`;
  }
  const up = job.phase === 'upload' ? 'active' : 'done';
  const reading = job.phase === 'reading' ? 'active' : 'todo';
  return html`
  <div class="narrow">
    <section class="card job" aria-busy="true">
      <div class="scan-art" aria-hidden="true"><div class="scan-doc"><i></i><i></i><i></i><i></i><i></i></div><div class="scan-line"></div></div>
      <h1>${t('load.extract.title')}</h1>
      <ol class="steps" aria-live="polite">
        ${stepItem(up, t('load.upload'))}
        ${stepItem(reading, t('load.primary'))}
        ${S.health.verifier !== 'none' ? stepItem(reading, verifierLabel()) : ''}
        ${stepItem('todo', t('load.compare'))}
      </ol>
      <p class="muted small">${t('load.parallel')}</p>
      <p class="elapsed" data-since="${job.started}"></p>
      <button type="button" class="btn btn-ghost" data-action="cancel-job">${t('load.cancel')}</button>
    </section>
  </div>`;
}

// ---------------------------------------------------------------- Check values

function viewCheck() {
  const d = S.draft;
  if (!d) return emptyState(t('results.none.title'), t('results.none.body'));
  const p = d.panel;
  const pending = p.results.filter(needsCheck).length;
  const mismatches = p.results.filter((r) => r.verify?.status === 'mismatch').length;
  const agree = p.results.filter((r) => r.verify?.status === 'agree').length;
  const noVerifier = p.verifier === 'none' || p.results.every((r) => r.verify?.status === 'unverified');

  return html`
  ${d.demo ? demoBanner() : ''}
  <header class="page-head">
    <div>
      <p class="eyebrow">${icon('checks', { size: 16 })}${t('nav.home')} › ${t('check.title')}</p>
      <h1>${t('check.title')}</h1>
      <p class="lead">${t('check.lead')}</p>
    </div>
  </header>

  ${d.demo ? html`<div class="callout callout-info">${icon('info', { size: 20 })}<p>${t('check.demoNote')}</p></div>` : ''}
  ${noVerifier ? html`<div class="callout callout-warn" role="note">${icon('alert', { size: 20 })}<p>${t('check.verifier.none')}</p></div>` : ''}

  <section class="card check-meta">
    <label class="field">
      <span class="field-label">${t('check.lab')}</span>
      <input type="text" id="chk-lab" value="${p.lab_name || ''}" data-change="draft-lab" autocomplete="off">
    </label>
    <label class="field">
      <span class="field-label">${t('check.date')}</span>
      <input type="date" id="chk-date" value="${p.collected_date || ''}" data-change="draft-date">
    </label>
    <div class="field">
      <span class="field-label">${t('check.source')}</span>
      <span class="field-static">${langName(p.source_language) || '—'}</span>
    </div>
    <div class="stat-row">
      <div class="stat"><span class="stat-num">${p.results.length}</span><span class="stat-label">${t('check.stats.found')}</span></div>
      <div class="stat stat-ok"><span class="stat-num">${agree}</span><span class="stat-label">${t('check.stats.agree')}</span></div>
      <div class="stat ${mismatches ? 'stat-warn' : ''}"><span class="stat-num">${mismatches}</span><span class="stat-label">${t('check.stats.mismatch')}</span></div>
    </div>
  </section>

  ${p.warnings?.length ? html`
    <div class="callout callout-info">${icon('info', { size: 20 })}
      <div><strong>${t('check.warnings')}</strong><ul>${p.warnings.map((w) => html`<li>${w}</li>`)}</ul></div>
    </div>` : ''}

  <section class="card table-card">
    <table class="check-table">
      <caption class="visually-hidden">${t('check.title')}</caption>
      <thead><tr>
        <th scope="col">${t('check.col.test')}</th>
        <th scope="col">${t('check.col.value')}</th>
        <th scope="col">${t('check.col.unit')}</th>
        <th scope="col">${t('check.col.ref')}</th>
        <th scope="col">${t('check.col.status')}</th>
        <th scope="col">${t('check.col.verify')}</th>
        <th scope="col"><span class="visually-hidden">${t('common.delete')}</span></th>
      </tr></thead>
      <tbody>${p.results.map(checkRow)}</tbody>
    </table>
  </section>

  <div class="sticky-bar">
    <div class="sticky-inner">
      <div class="sticky-status" aria-live="polite">
        ${pending
          ? html`<span class="pill s-warn">${icon('alert', { size: 14 })}<span>${t('check.pending', { n: pending })}</span></span><span class="muted small hide-sm">${t('check.pendingHint')}</span>`
          : html`<span class="pill s-normal">${icon('check', { size: 14 })}<span>${t('verify.agree')}</span></span>`}
      </div>
      <div class="btn-row">
        <button type="button" class="btn btn-ghost" data-action="restart">${t('check.restart')}</button>
        <button type="button" class="btn btn-primary" id="btn-confirm" data-action="confirm-check" ${raw(pending ? 'aria-disabled="true"' : '')}>${t('check.confirm')}${icon('arrowRight', { size: 18 })}</button>
      </div>
    </div>
  </div>`;
}

function checkRow(r) {
  const st = r.verify?.status || 'unverified';
  const mismatch = st === 'mismatch';
  const open = needsCheck(r);
  const cls = mismatch ? (open ? 'row-mismatch' : 'row-resolved') : '';
  const name = displayName(r);
  return html`
  <tr class="${cls}" id="row-${r.id}">
    <th scope="row" data-label="${t('check.col.test')}">
      <span class="cell-name">${name}</span>
      ${r.name && r.name !== name ? html`<span class="cell-sub">${r.name}</span>` : ''}
    </th>
    <td class="c-value" data-label="${t('check.col.value')}">
      <input type="text" class="value-input" id="val-${r.id}" value="${r.value_text ?? ''}" data-change="check-value" data-id="${r.id}"
        aria-label="${t('check.edit', { name })}" autocomplete="off" spellcheck="false" ${raw(open ? 'aria-invalid="true"' : '')}>
      ${r.unit ? html`<span class="unit-inline" aria-hidden="true">${r.unit}</span>` : ''}
      ${mismatch ? html`
        <div class="readings">
          <span class="small">${t('check.readings', { a: r._claude ?? r.value_text, b: r.verify.verifier_value ?? '—' })}</span>
          ${open ? html`<span class="btn-row tight">
            <button type="button" class="chip-btn" id="use-a-${r.id}" data-action="use-reading" data-id="${r.id}" data-v="${r._claude ?? r.value_text}">${t('check.use', { v: r._claude ?? r.value_text })}</button>
            ${r.verify.verifier_value != null ? html`<button type="button" class="chip-btn" id="use-b-${r.id}" data-action="use-reading" data-id="${r.id}" data-v="${r.verify.verifier_value}">${t('check.use', { v: r.verify.verifier_value })}</button>` : ''}
          </span>` : ''}
        </div>` : ''}
    </td>
    <td class="c-unit" data-label="${t('check.col.unit')}">${r.unit || '—'}</td>
    <td class="c-ref" data-label="${t('check.col.ref')}">${refText(r) || '—'}</td>
    <td class="c-status" data-label="${t('check.col.status')}">${pill(r.flag || 'unknown')}</td>
    <td class="c-verify" data-label="${t('check.col.verify')}">
      ${r._confirmed || r._edited
        ? html`<span class="vbadge v-ok">${icon('edit', { size: 14 })}<span>${t(r._edited ? 'check.edited' : 'check.resolved')}</span></span>`
        : verifyBadge(st)}
    </td>
    <td class="cell-actions">
      <button type="button" class="icon-btn" id="rm-${r.id}" data-action="remove-row" data-id="${r.id}" aria-label="${t('check.remove', { name })}">${icon('trash', { size: 18 })}</button>
    </td>
  </tr>`;
}

function updateDraftResult(id, fn) {
  const p = S.draft.panel;
  p.results = p.results.map((r) => (r.id === id ? fn(r) : r));
  saveDraft();
}

function confirmDraft() {
  const d = S.draft;
  if (!d) return;
  const pending = d.panel.results.filter(needsCheck).length;
  if (pending) {
    const first = d.panel.results.find(needsCheck);
    const el = document.getElementById(`val-${first.id}`);
    el?.focus();
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    toast(t('check.pendingHint'));
    return;
  }
  let rec;
  if (d.demo) {
    rec = store.addRecord(d.panel, { demo: true, explanations: demoExplanations(2) });
    S.demoLoadingUntil = Date.now() + 1400;
    setTimeout(() => render(), 1450);
  } else {
    rec = store.addRecord(d.panel);
  }
  S.scope = rec.demo ? 'demo' : 'real';
  S.draft = null;
  saveDraft();
  navigate(`#/results/${rec.id}`);
}

// ---------------------------------------------------------------- Results

function resolveRecord(arg) {
  const rec = (arg && store.getRecord(arg)) || (S.lastRecordId && store.getRecord(S.lastRecordId)) || scopedRecords()[0] || store.latestRecord();
  if (rec) { S.lastRecordId = rec.id; S.scope = rec.demo ? 'demo' : 'real'; }
  return rec;
}

const explainKey = (rec) => `${rec.id}:${getLang()}:${S.level}`;

function ensureExplanation(rec) {
  if (!rec || rec.demo) return;
  if (store.getExplanation(rec, getLang(), S.level)) return;
  if (S.explain[explainKey(rec)]) return;
  if (S.health.status !== 'ok') return;
  startExplain(rec);
}

async function startExplain(rec) {
  const key = explainKey(rec);
  const lang = getLang();
  const level = S.level;
  const ctl = new AbortController();
  S.explain[key] = { status: 'loading', started: Date.now(), ctl };
  queueMicrotask(() => render());
  try {
    const payload = {
      panel: cleanPanel(rec.panel),
      history: store.historyBefore(rec).map(cleanPanel),
      profile: store.getProfile(),
      language: lang,
      level,
    };
    const exp = await api.explain(payload, ctl.signal);
    store.setExplanation(rec.id, lang, level, exp);
    delete S.explain[key];
  } catch (e) {
    if (e.name === 'AbortError') delete S.explain[key];
    else S.explain[key] = { status: 'error', error: e };
  }
  render();
}

function viewResults(arg) {
  const rec = resolveRecord(arg);
  if (!rec) return html`<h1 class="visually-hidden">${t('results.title')}</h1>${emptyState(t('results.none.title'), t('results.none.body'))}`;
  ensureExplanation(rec);

  const p = rec.panel;
  const lang = getLang();
  const exp = store.getExplanation(rec, lang, S.level);
  const job = S.explain[explainKey(rec)];
  const demoLoading = rec.demo && Date.now() < S.demoLoadingUntil;
  const loading = demoLoading || job?.status === 'loading';
  const showExp = exp && !demoLoading ? exp : null;
  const records = store.listRecords().filter((r) => !!r.demo === !!rec.demo);

  const counts = { out: 0, normal: 0 };
  p.results.forEach((r) => { const s = statusOf(r, showExp); if (s === 'low' || s === 'high') counts.out++; else if (s === 'normal') counts.normal++; });
  const visible = p.results.filter((r) => {
    const s = statusOf(r, showExp);
    return S.filter === 'all' || (S.filter === 'out' ? s === 'low' || s === 'high' : s === 'normal');
  });
  // Out-of-range first, keep original order otherwise.
  const rank = (r) => { const s = statusOf(r, showExp); return s === 'low' || s === 'high' ? 0 : s === 'unknown' ? 2 : 1; };
  visible.sort((a, b) => rank(a) - rank(b));

  return html`
  ${rec.demo ? demoBanner() : ''}
  <header class="page-head">
    <div>
      <h1>${t('results.title')}</h1>
      <p class="meta-line">
        ${p.lab_name ? html`<span>${icon('flask', { size: 16 })}${p.lab_name}</span>` : ''}
        <span>${icon('clock', { size: 16 })}${p.collected_date ? t('results.collected', { date: fmtDate(p.collected_date) }) : t('results.noDate')}</span>
        ${p.source_language && p.source_language !== lang ? html`<span>${icon('link', { size: 16 })}${t('results.formLang', { lang: langName(p.source_language) })}</span>` : ''}
        ${rec.demo ? html`<span class="tag tag-demo">${t('demo.badge')}</span>` : ''}
      </p>
    </div>
    <div class="head-controls">
      ${records.length > 1 ? html`
        <label class="field field-inline">
          <span class="field-label">${t('results.panelPicker')}</span>
          <select id="rec-picker" data-change="pick-record">
            ${records.map((r) => html`<option value="${r.id}" ${raw(r.id === rec.id ? 'selected' : '')}>${r.panel.collected_date ? fmtDate(r.panel.collected_date) : r.saved_at.slice(0, 10)} · ${r.panel.lab_name || ''}</option>`)}
          </select>
        </label>` : ''}
      ${!rec.demo ? html`<div class="seg" role="group" aria-label="${t('results.level')}">
        ${['simple', 'detailed'].map((lv) => html`<button type="button" class="seg-btn" id="lvl-${lv}" data-action="level" data-level="${lv}" aria-pressed="${S.level === lv}">${t(`level.${lv}`)}</button>`)}
      </div>` : ''}
    </div>
  </header>

  ${loading ? explainLoading(rec, demoLoading, job) : ''}
  ${job?.status === 'error' ? errorCard(job.error, { retry: 'retry-explain', back: false, demo: S.health.status !== 'ok' }) : ''}
  ${!exp && !loading && job?.status !== 'error' ? html`
    <div class="callout callout-info" role="status">
      ${icon('info', { size: 20 })}
      <div><p>${rec.demo ? t('results.demoMissing') : t('results.notExplained')}</p>
      ${!rec.demo ? html`<button type="button" class="btn btn-primary btn-sm" data-action="retry-explain">${icon('sparkles', { size: 16 })}${t('results.explainNow')}</button>` : ''}</div>
    </div>` : ''}

  ${showExp ? redFlags(showExp, p) : ''}

  ${showExp ? html`
    <section class="card summary-card" aria-labelledby="sum-title">
      <div class="section-head">
        <h2 id="sum-title">${icon('sparkles', { size: 20 })}${t('results.summary')}</h2>
        ${speakButton({ id: `sum-${rec.id}`, text: showExp.summary, lang, name: t('results.summary') })}
      </div>
      <p class="summary-text">${showExp.summary}</p>
      <p class="ai-note">${icon('info', { size: 14 })}${t('results.aiNote')}</p>
    </section>` : ''}

  ${showExp?.changes?.length ? html`
    <section class="card changes-card" aria-labelledby="chg-title">
      <h2 id="chg-title">${t('results.changes')}</h2>
      <ul class="changes">
        ${showExp.changes.map((c) => html`
          <li><span class="dir dir-${c.direction}" aria-hidden="true">${icon(c.direction === 'up' ? 'up' : c.direction === 'down' ? 'down' : 'minus', { size: 16 })}</span>
            <span><strong>${changeName(c.key, p)}</strong> <span class="visually-hidden">(${t(`trend.${c.direction}`)})</span> — ${c.text}</span>
            <a class="link-sm" href="#/trends/${encodeURIComponent(c.key)}">${t('results.toTrends')}</a></li>`)}
      </ul>
    </section>` : ''}

  <section aria-labelledby="vals-title" class="values-section">
    <div class="section-head">
      <h2 id="vals-title">${t('results.values')}</h2>
      <div class="seg" role="group" aria-label="${t('results.filter.label')}">
        ${[['all', p.results.length], ['out', counts.out], ['normal', counts.normal]].map(([f, n]) => html`
          <button type="button" class="seg-btn" id="flt-${f}" data-action="filter" data-filter="${f}" aria-pressed="${S.filter === f}">${t(`results.filter.${f}`)} <span class="count">${n}</span></button>`)}
      </div>
    </div>
    <div class="value-grid">${visible.map((r) => valueCard(r, showExp, (showExp?.red_flags || []).find((f) => f.result_id === r.id)))}</div>
  </section>

  ${showExp ? html`
    <section aria-labelledby="pat-title" class="patterns-section">
      <h2 id="pat-title">${t('results.patterns')}</h2>
      ${showExp.patterns?.length ? html`<div class="pattern-grid">${showExp.patterns.map((pt, i) => patternCard(pt, p, `pat-${rec.id}-${i}`, lang))}</div>`
        : html`<p class="muted">${t('results.patterns.none')}</p>`}
    </section>

    ${showExp.doctor_questions?.length ? html`
      <section class="card questions-card" aria-labelledby="q-title">
        <div class="section-head">
          <h2 id="q-title">${icon('stethoscope', { size: 20 })}${t('results.questions')}</h2>
          <button type="button" class="btn btn-ghost btn-sm" id="btn-copy-q" data-action="copy-questions">${icon('copy', { size: 16 })}${t('results.copy')}</button>
        </div>
        <ol class="questions">${showExp.doctor_questions.map((q) => html`<li>${q}</li>`)}</ol>
      </section>` : ''}

    <div class="btn-row action-row">
      <a class="btn btn-primary" href="#/summary/${rec.id}">${icon('printer', { size: 18 })}${t('results.toSummary')}</a>
      <a class="btn btn-secondary" href="#/trends">${icon('trends', { size: 18 })}${t('results.toTrends')}</a>
      <a class="btn btn-secondary" href="#/chat">${icon('chat', { size: 18 })}${t('results.toChat')}</a>
    </div>
    ${showExp.disclaimer ? html`<p class="exp-disclaimer">${icon('info', { size: 14 })}${showExp.disclaimer}</p>` : ''}
  ` : ''}`;
}

function changeName(key, panel) {
  const r = panel.results.find((x) => x.key === key);
  return r ? displayName(r) : displayName({ key, name: key });
}

function explainLoading(rec, demo, job) {
  return html`
  <section class="card job job-inline" aria-busy="true">
    <h2>${t('load.explain.title')}</h2>
    <ol class="steps" aria-live="polite">
      ${demo ? stepItem('active', t('load.demo')) : html`
        ${stepItem('active', t('load.explain.ai'))}
        ${stepItem('active', t('load.explain.rules'))}
        ${stepItem('active', t('load.explain.patterns'))}`}
    </ol>
    ${job?.started ? html`<p class="elapsed" data-since="${job.started}"></p>` : ''}
  </section>`;
}

function redFlags(exp, panel) {
  const flags = exp.red_flags || [];
  if (!flags.length) return '';
  const groups = ['urgent', 'soon'].map((lv) => [lv, flags.filter((f) => (f.level === 'urgent' ? 'urgent' : 'soon') === lv)]).filter(([, fs]) => fs.length);
  return html`
  <section class="flags" aria-label="${t('flags.region')}">
    ${groups.map(([lv, fs]) => html`
      <div class="flag-banner flag-${lv}" role="${lv === 'urgent' ? 'alert' : 'status'}">
        <span class="flag-icon" aria-hidden="true">${icon(lv === 'urgent' ? 'alert' : 'alertCircle', { size: 26 })}</span>
        <div class="flag-body">
          <h2>${t(`flags.title.${lv}`)}</h2>
          <ul>
            ${fs.map((f) => {
              const r = panel.results.find((x) => x.id === f.result_id);
              return html`<li>
                <p>${f.message}</p>
                <p class="flag-meta">
                  ${r ? html`<button type="button" class="chip-btn" data-action="jump" data-target="v-${r.id}">${displayName(r)}: ${fmtVal(r)} ${r.unit || ''}</button>` : ''}
                  <span class="src src-${f.source}">${icon(f.source === 'rule' ? 'shield' : 'sparkles', { size: 13 })}${t(`flags.source.${f.source === 'rule' ? 'rule' : 'ai'}`)}</span>
                </p>
              </li>`;
            })}
          </ul>
        </div>
      </div>`)}
  </section>`;
}

function rangeBar(r) {
  const g = rangeGeometry(r.value, r.ref_low, r.ref_high);
  if (!g) return '';
  const st = r.flag || 'unknown';
  const label = isNum(r.ref_low) && isNum(r.ref_high)
    ? t('results.bar', { name: displayName(r), value: `${fmtVal(r)} ${r.unit || ''}`.trim(), low: fmtNum(r.ref_low), high: fmtNum(r.ref_high) })
    : `${displayName(r)}: ${fmtVal(r)} ${r.unit || ''}. ${t('results.ref', { r: refText(r) })}`;
  return html`
  <div class="rbar" role="img" aria-label="${label}">
    <div class="rbar-track">
      <div class="rbar-band" style="left:${g.bandStart.toFixed(2)}%;width:${(g.bandEnd - g.bandStart).toFixed(2)}%"></div>
      <div class="rbar-marker s-${st} ${g.clipped ? `clipped-${g.clipped}` : ''}" style="left:${g.marker.toFixed(2)}%"></div>
    </div>
    <div class="rbar-labels" aria-hidden="true">
      ${isNum(r.ref_low) ? html`<span style="left:${g.bandStart.toFixed(2)}%">${fmtNum(r.ref_low)}</span>` : ''}
      ${isNum(r.ref_high) ? html`<span style="left:${g.bandEnd.toFixed(2)}%">${fmtNum(r.ref_high)}</span>` : ''}
    </div>
  </div>`;
}

function valueCard(r, exp, flag) {
  const st = statusOf(r, exp);
  const lv = flag ? (flag.level === 'urgent' ? 'urgent' : 'soon') : null;
  const item = exp?.items?.find((i) => i.id === r.id);
  const name = displayName(r);
  return html`
  <article class="vcard vs-${st} ${lv === 'urgent' ? 'vs-urgent' : ''}" id="v-${r.id}" tabindex="-1" aria-labelledby="vt-${r.id}">
    ${lv ? html`<p class="vflag vflag-${lv}">${icon(lv === 'urgent' ? 'alert' : 'alertCircle', { size: 14 })}<span>${t(`flags.title.${lv}`)}</span></p>` : ''}
    <header class="vcard-head">
      <h3 id="vt-${r.id}">${name}</h3>
      ${pill(st)}
    </header>
    <p class="vcard-value"><span class="num">${fmtVal(r)}</span> <span class="unit">${r.unit || ''}</span></p>
    ${showConverted(r) ? html`<p class="converted">${t('results.converted', { v: fmtNum(r.std_value), u: r.std_unit })}</p>` : ''}
    ${rangeBar(r)}
    <p class="vcard-ref">${refText(r) ? t('results.ref', { r: `${refText(r)} ${r.unit || ''}`.trim() }) : t('results.noRef')}</p>
    ${item?.plain ? html`<p class="plain">${item.plain}</p>` : ''}
    <p class="vcard-foot">
      ${r.name && r.name !== name ? html`<span class="small muted">${t('results.asPrinted', { name: r.name })}</span>` : ''}
      ${r._edited ? html`<span class="vbadge v-ok">${icon('edit', { size: 13 })}<span>${t('check.edited')}</span></span>` : ''}
      ${!r._edited && r.verify?.status === 'missing_in_verifier' ? verifyBadge('missing_in_verifier') : ''}
    </p>
  </article>`;
}

function patternCard(pt, panel, ttsId, lang) {
  const linked = (pt.result_ids || []).map((id) => panel.results.find((r) => r.id === id)).filter(Boolean);
  const qs = pt.questions_for_doctor || [];
  const spoken = [pt.title, pt.explanation, qs.length ? `${t('results.patterns.ask')}:` : '', ...qs].filter(Boolean).join('\n');
  return html`
  <article class="card pattern">
    <div class="pattern-head">
      <h3>${icon('link', { size: 18 })}${pt.title}</h3>
      ${speakButton({ id: ttsId, text: spoken, lang, name: pt.title })}
    </div>
    ${linked.length ? html`
      <div class="pattern-links" aria-label="${t('results.patterns.related')}">
        ${linked.map((r) => html`<button type="button" class="chip-btn chip-${r.flag}" data-action="jump" data-target="v-${r.id}">${icon(STATUS_ICON[r.flag] || 'minus', { size: 13 })}${displayName(r)}</button>`)}
      </div>` : ''}
    <p>${pt.explanation}</p>
    ${pt.questions_for_doctor?.length ? html`
      <div class="ask">
        <p class="ask-title">${icon('help', { size: 16 })}${t('results.patterns.ask')}</p>
        <ul>${pt.questions_for_doctor.map((q) => html`<li>${q}</li>`)}</ul>
      </div>` : ''}
  </article>`;
}

// ---------------------------------------------------------------- Doctor summary

function viewSummary(arg) {
  const rec = resolveRecord(arg);
  if (!rec) return html`<h1 class="visually-hidden">${t('summary.title')}</h1>${emptyState(t('summary.title'), t('summary.none'))}`;
  const p = rec.panel;
  const exp = store.getExplanation(rec, getLang(), S.level) || store.getExplanation(rec, getLang(), S.level === 'simple' ? 'detailed' : 'simple');
  const prof = store.getProfile();
  const records = store.listRecords().filter((r) => !!r.demo === !!rec.demo);
  const older = records.filter((r) => r.id !== rec.id && store.recordDate(r) < store.recordDate(rec));
  const prevOf = (r) => {
    for (const o of older) {
      const pr = o.panel.results.find((x) => x.key && x.key === r.key);
      if (pr && (isNum(pr.value) || pr.value_text)) return { r: pr, date: o.panel.collected_date };
    }
    return null;
  };
  const prevText = (r) => {
    const prev = prevOf(r);
    if (!prev) return '—';
    const f = stdFactor(r);
    let v;
    if (isNum(prev.r.std_value) && prev.r.std_unit === r.std_unit && isNum(f) && f !== 0) v = `${fmtNum(prev.r.std_value / f)}`;
    else v = `${isNum(prev.r.value) ? fmtNum(prev.r.value) : prev.r.value_text} ${prev.r.unit !== r.unit ? prev.r.unit || '' : ''}`.trim();
    return `${v} (${fmtDate(prev.date, { month: 'short', year: 'numeric' })})`;
  };
  const sorted = [...p.results].sort((a, b) => {
    const ra = statusOf(a, exp); const rb = statusOf(b, exp);
    const k = (s) => (s === 'low' || s === 'high' ? 0 : 1);
    return k(ra) - k(rb);
  });
  const sexText = prof.sex ? t(`sex.${prof.sex}`) : t('summary.notSet');
  const today = new Date().toISOString().slice(0, 10);

  return html`
  ${rec.demo ? demoBanner() : ''}
  <header class="page-head no-print">
    <div>
      <h1>${t('summary.title')}</h1>
      <p class="lead">${t('summary.lead')}</p>
    </div>
    <div class="head-controls">
      ${records.length > 1 ? html`
        <label class="field field-inline">
          <span class="field-label">${t('results.panelPicker')}</span>
          <select id="sum-picker" data-change="pick-summary">
            ${records.map((r) => html`<option value="${r.id}" ${raw(r.id === rec.id ? 'selected' : '')}>${r.panel.collected_date ? fmtDate(r.panel.collected_date) : r.saved_at.slice(0, 10)} · ${r.panel.lab_name || ''}</option>`)}
          </select>
        </label>` : ''}
      <button type="button" class="btn btn-primary" data-action="print">${icon('printer', { size: 18 })}${t('summary.print')}</button>
    </div>
  </header>

  <article class="sheet" id="summary-sheet" aria-label="${t('summary.heading')}">
    <header class="sheet-head">
      <div class="sheet-brand">${icon('logo', { size: 22 })}<span>LabLens</span></div>
      <div>
        <h2 class="sheet-title">${t('summary.heading')}${rec.demo ? html` <span class="tag tag-demo">${t('demo.badge')}</span>` : ''}</h2>
        <p class="sheet-sub">${t('summary.prepared', { date: fmtDate(today) })}</p>
      </div>
    </header>

    <div class="sheet-grid">
      <section class="sheet-box">
        <h3>${t('summary.patient')}</h3>
        <dl>
          <div><dt>${t('sex.label')}</dt><dd>${sexText}</dd></div>
          <div><dt>${t('age.label')}</dt><dd>${prof.age ?? t('summary.notSet')}</dd></div>
          ${prof.sex === 'female' ? html`<div><dt>${t('pregnant.label')}</dt><dd>${prof.pregnant ? t('yes') : t('no')}</dd></div>` : ''}
          ${prof.notes ? html`<div class="wide"><dt>${t('notes.label')}</dt><dd>${prof.notes}</dd></div>` : ''}
        </dl>
      </section>
      <section class="sheet-box">
        <h3>${t('summary.report')}</h3>
        <dl>
          <div><dt>${t('check.lab')}</dt><dd>${p.lab_name || '—'}</dd></div>
          <div><dt>${t('check.date')}</dt><dd>${p.collected_date ? fmtDate(p.collected_date) : '—'}</dd></div>
          <div><dt>${t('check.source')}</dt><dd>${langName(p.source_language) || '—'}</dd></div>
        </dl>
      </section>
    </div>

    ${exp?.red_flags?.length ? html`
      <section class="sheet-flags">
        <h3>${t('summary.flags')}</h3>
        <ul>${exp.red_flags.map((f) => html`<li class="sf-${f.level === 'urgent' ? 'urgent' : 'soon'}">${icon(f.level === 'urgent' ? 'alert' : 'alertCircle', { size: 14 })}<strong>${t(`flags.title.${f.level === 'urgent' ? 'urgent' : 'soon'}`)}:</strong> ${f.message} <em>(${t(`flags.source.${f.source === 'rule' ? 'rule' : 'ai'}`)})</em></li>`)}</ul>
      </section>` : ''}

    <section>
      <h3>${t('summary.allValues')}</h3>
      <div class="table-scroll sheet-scroll"><table class="sheet-table">
        <thead><tr>
          <th scope="col">${t('check.col.test')}</th><th scope="col">${t('check.col.value')}</th><th scope="col">${t('check.col.unit')}</th>
          <th scope="col">${t('check.col.ref')}</th><th scope="col">${t('check.col.status')}</th><th scope="col">${t('summary.previous')}</th>
        </tr></thead>
        <tbody>
          ${sorted.map((r) => {
            const st = statusOf(r, exp);
            const out = st === 'low' || st === 'high';
            return html`<tr class="${out ? 'sheet-out' : ''}">
              <th scope="row">${displayName(r)}${r.name && r.name !== displayName(r) ? html`<span class="sheet-orig">${r.name}</span>` : ''}</th>
              <td class="num">${fmtVal(r)}${showConverted(r) ? html`<span class="sheet-orig">≈ ${fmtNum(r.std_value)} ${r.std_unit}</span>` : ''}</td>
              <td>${r.unit || ''}</td>
              <td>${refText(r)}</td>
              <td class="sheet-st">${icon(STATUS_ICON[st] || 'minus', { size: 12 })} ${t(`status.${st}`)}</td>
              <td>${prevText(r)}</td>
            </tr>`;
          })}
        </tbody>
      </table></div>
    </section>

    ${exp ? html`
      ${exp.patterns?.length ? html`
        <section>
          <h3>${t('summary.patterns')}</h3>
          <ul class="sheet-list">${exp.patterns.map((pt) => html`<li><strong>${pt.title}</strong> — ${(pt.result_ids || []).map((id) => p.results.find((r) => r.id === id)).filter(Boolean).map(displayName).join(', ')}</li>`)}</ul>
        </section>` : ''}
      ${exp.doctor_questions?.length ? html`
        <section>
          <h3>${t('summary.questions')}</h3>
          <ol class="sheet-questions">${exp.doctor_questions.map((q) => html`<li>${q}</li>`)}</ol>
        </section>` : ''}
    ` : html`<p class="muted small">${t('summary.noExplanation')}</p>`}

    <footer class="sheet-foot">${t('summary.footer')}</footer>
  </article>`;
}

// ---------------------------------------------------------------- Profile & data

function viewProfile() {
  const prof = store.getProfile();
  const recs = store.listRecords();
  return html`
  <header class="page-head">
    <div>
      <h1>${t('profile.title')}</h1>
      <p class="lead">${t('profile.lead')}</p>
    </div>
  </header>

  <div class="profile-grid">
    <section class="card" aria-labelledby="about-title">
      <h2 id="about-title">${icon('user', { size: 20 })}${t('profile.about')}</h2>
      <form class="form" id="profile-form" data-submit="profile">
        <div class="form-row">
          <label class="field">
            <span class="field-label">${t('sex.label')}</span>
            <select id="pf-sex" name="sex" data-change="profile">
              <option value="" ${raw(!prof.sex ? 'selected' : '')}>${t('sex.unset')}</option>
              <option value="female" ${raw(prof.sex === 'female' ? 'selected' : '')}>${t('sex.female')}</option>
              <option value="male" ${raw(prof.sex === 'male' ? 'selected' : '')}>${t('sex.male')}</option>
            </select>
          </label>
          <label class="field">
            <span class="field-label">${t('age.label')}</span>
            <input type="number" id="pf-age" name="age" min="0" max="120" inputmode="numeric" placeholder="${t('profile.ageHint')}" value="${prof.age ?? ''}" data-change="profile">
          </label>
        </div>
        ${prof.sex === 'female' ? html`
          <label class="check-field">
            <input type="checkbox" id="pf-preg" name="pregnant" ${raw(prof.pregnant ? 'checked' : '')} data-change="profile">
            <span>${t('pregnant.label')}</span>
          </label>` : ''}
        <label class="field">
          <span class="field-label">${t('notes.label')}</span>
          <textarea id="pf-notes" name="notes" rows="3" maxlength="2000" placeholder="${t('profile.notesHint')}" data-change="profile">${prof.notes || ''}</textarea>
        </label>
        <p class="muted small" id="pf-status" aria-live="polite"></p>
      </form>
    </section>

    <section class="card" aria-labelledby="hist-title">
      <h2 id="hist-title">${icon('results', { size: 20 })}${t('profile.history')}</h2>
      ${recs.length ? html`
        <ul class="record-list">
          ${recs.map((r) => {
            const label = `${r.panel.collected_date ? fmtDate(r.panel.collected_date) : r.saved_at.slice(0, 10)} · ${r.panel.lab_name || ''}`;
            return html`
            <li class="record">
              <div class="record-main">
                <a href="#/results/${r.id}" class="record-title">${label}</a>
                <span class="small muted">${t('profile.values', { n: r.panel.results.length })}</span>
                ${r.demo ? html`<span class="tag tag-demo">${t('demo.badge')}</span>` : ''}
              </div>
              <button type="button" class="icon-btn" id="del-${r.id}" data-action="delete-record" data-id="${r.id}" aria-label="${t('profile.deleteOne', { name: label })}">${icon('trash', { size: 18 })}</button>
            </li>`;
          })}
        </ul>` : html`<p class="muted">${t('profile.history.empty')}</p>`}
    </section>

    <section class="card data-card" aria-labelledby="data-title">
      <h2 id="data-title">${icon('lock', { size: 20 })}${t('profile.data')}</h2>
      <p class="muted small">${t('profile.dataHint')}</p>
      <div class="btn-row">
        <button type="button" class="btn btn-secondary" data-action="export">${icon('download', { size: 18 })}${t('profile.export')}</button>
        <button type="button" class="btn btn-secondary" data-action="import">${icon('upload', { size: 18 })}${t('profile.import')}</button>
        <input type="file" id="import-input" class="visually-hidden" tabindex="-1" aria-hidden="true" accept="application/json,.json" data-change="import">
      </div>
      <div class="danger-zone">
        ${store.hasDemo() ? html`<button type="button" class="btn btn-ghost" data-action="remove-demo">${icon('flask', { size: 18 })}${t('demo.exit')}</button>` : ''}
        <button type="button" class="btn btn-danger-ghost" data-action="delete-all">${icon('trash', { size: 18 })}${t('profile.deleteAll')}</button>
      </div>
    </section>
  </div>`;
}

function readProfileForm() {
  const f = document.getElementById('profile-form');
  if (!f) return;
  const sex = f.sex.value || null;
  const ageRaw = f.age.value.trim();
  const age = ageRaw === '' ? null : Math.max(0, Math.min(120, Math.round(Number(ageRaw))));
  store.saveProfile({
    sex,
    age: Number.isFinite(age) ? age : null,
    pregnant: sex === 'female' && f.pregnant ? f.pregnant.checked : false,
    notes: f.notes.value.trim(),
  });
}

// ---------------------------------------------------------------- demo

function startDemo() {
  store.removeDemo();
  DEMO_PANELS.slice(0, 2).forEach((p, i) => store.addRecord(clone(p), { demo: true, explanations: demoExplanations(i) }));
  const prof = store.getProfile();
  if (!prof.sex && prof.age == null && !prof.notes) store.saveProfile(DEMO_PROFILE);
  S.scope = 'demo';
  S.lastRecordId = null;
  S.draft = { panel: clone(DEMO_PANELS[2]), demo: true };
  saveDraft();
  S.job = null;
  navigate('#/check');
}

function removeDemoData() {
  store.removeDemo();
  if (store.getProfile().notes === DEMO_PROFILE.notes) store.saveProfile({});
  if (S.draft?.demo) { S.draft = null; saveDraft(); }
  S.scope = null;
  S.lastRecordId = null;
  toast(t('demo.removed'));
  const r = parseRoute().name;
  if (['results', 'summary', 'check'].includes(r)) navigate('#/');
  else render();
}

// ---------------------------------------------------------------- actions

const actions = {
  lang: (el) => { setLang(el.dataset.lang); store.setPref('lang', el.dataset.lang); },
  'pick-files': () => document.getElementById('file-input')?.click(),
  'take-photo': () => takePhoto(),
  tts: (el) => toggleSpeech(el),
  'remove-file': (el) => {
    const i = Number(el.dataset.index);
    const [f] = S.files.splice(i, 1);
    if (f?._url) URL.revokeObjectURL(f._url);
    S.fileError = '';
    render();
    (document.getElementById(`rm-file-${Math.min(i, S.files.length - 1)}`) || document.getElementById('btn-choose'))?.focus();
  },
  'clear-files': () => { S.files.forEach((f) => f._url && URL.revokeObjectURL(f._url)); S.files = []; S.fileError = ''; S.fileNote = ''; render(); document.getElementById('btn-choose')?.focus(); },
  analyze: () => startExtract(),
  'try-demo': () => startDemo(),
  'try-sample': async (el) => {
    el.setAttribute('aria-busy', 'true');
    try {
      const f = await api.fetchSample(getLang());
      S.files = [];
      addFiles([f]);
      startExtract();
    } catch (e) {
      el.removeAttribute('aria-busy');
      S.fileError = e.code === 'network' ? t('err.network') : t('err.generic');
      render();
    }
  },
  'cancel-job': () => { S.job?.ctl?.abort(); },
  'retry-job': () => { if (S.files.length) startExtract(); else { S.job = null; navigate('#/'); } },
  'use-reading': (el) => {
    updateDraftResult(el.dataset.id, (r) => ({ ...applyEdit(r, el.dataset.v), _edited: false, _confirmed: true, _claude: r._claude ?? r.value_text }));
    render();
    document.getElementById(`val-${el.dataset.id}`)?.focus();
  },
  'remove-row': (el) => {
    const p = S.draft.panel;
    const idx = p.results.findIndex((r) => r.id === el.dataset.id);
    p.results = p.results.filter((r) => r.id !== el.dataset.id);
    saveDraft();
    render();
    const next = p.results[Math.min(idx, p.results.length - 1)];
    (next && document.getElementById(`rm-${next.id}`))?.focus();
  },
  'confirm-check': () => confirmDraft(),
  restart: () => { S.draft = null; saveDraft(); navigate('#/'); },
  'remove-demo': () => removeDemoData(),
  filter: (el) => { S.filter = el.dataset.filter; render(); },
  level: (el) => {
    const rec = resolveRecord(parseRoute().arg);
    if (rec?.demo) { toast(t('results.demoLevel')); return; }
    S.level = el.dataset.level; store.setPref('level', S.level); render();
  },
  'retry-explain': () => {
    const rec = resolveRecord(parseRoute().arg);
    if (!rec) return;
    delete S.explain[explainKey(rec)];
    startExplain(rec);
  },
  jump: (el) => {
    const target = document.getElementById(el.dataset.target);
    if (!target) {
      S.filter = 'all'; render();
      return document.getElementById(el.dataset.target)?.scrollIntoView({ block: 'center' });
    }
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
  },
  'copy-questions': async () => {
    const rec = resolveRecord(parseRoute().arg);
    const exp = store.getExplanation(rec, getLang(), S.level);
    const text = (exp?.doctor_questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n');
    try { await navigator.clipboard.writeText(text); toast(t('results.copied')); } catch { toast(t('err.generic')); }
  },
  print: () => window.print(),
  scope: (el) => { S.scope = el.dataset.scope; S.lastRecordId = null; S.trendKey = null; render(); },
  'trend-key': (el) => {
    S.trendKey = el.dataset.key;
    history.replaceState(null, '', `#/trends/${encodeURIComponent(el.dataset.key)}`);
    render();
    if (window.matchMedia('(max-width: 860px)').matches) {
      document.getElementById('trend-title')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  },
  export: () => {
    const blob = new Blob([JSON.stringify(store.exportData(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lablens-export-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  import: () => document.getElementById('import-input')?.click(),
  'delete-all': async () => {
    const ok = await confirmDialog({ title: t('profile.confirm.title'), body: t('profile.confirm.body'), yes: t('profile.confirm.yes'), no: t('common.cancel') });
    if (!ok) return;
    store.deleteAll();
    S.draft = null; saveDraft();
    S.chat.messages = []; S.explain = {}; S.scope = null; S.lastRecordId = null;
    toast(t('profile.deleted'));
    render();
  },
  'delete-record': async (el) => {
    const ok = await confirmDialog({ title: t('profile.confirmOne.title'), body: t('profile.confirmOne.body'), yes: t('common.delete'), no: t('common.cancel') });
    if (!ok) return;
    store.deleteRecord(el.dataset.id);
    if (S.lastRecordId === el.dataset.id) S.lastRecordId = null;
    toast(t('profile.deletedOne'));
    render();
  },
  ...chatActions(ctx),
};

const changes = {
  files: (el) => { addFiles(el.files); el.value = ''; },
  'draft-lab': (el) => { S.draft.panel.lab_name = el.value.trim() || null; saveDraft(); },
  'draft-date': (el) => { S.draft.panel.collected_date = el.value || null; saveDraft(); },
  'check-value': (el) => {
    const id = el.dataset.id;
    const r = S.draft.panel.results.find((x) => x.id === id);
    if (!r || String(r.value_text ?? '') === el.value.trim()) return;
    updateDraftResult(id, (x) => ({ ...applyEdit(x, el.value), _claude: x._claude ?? x.value_text, _confirmed: false }));
    setTimeout(() => render(), 0); // after focus has moved, so it can be restored
  },
  'pick-record': (el) => navigate(`#/results/${el.value}`),
  'pick-summary': (el) => navigate(`#/summary/${el.value}`),
  profile: () => {
    const wasSex = store.getProfile().sex;
    readProfileForm();
    const st = document.getElementById('pf-status');
    if (st) st.textContent = t('profile.saved');
    if (store.getProfile().sex !== wasSex) setTimeout(() => render(), 0);
  },
  import: async (el) => {
    const f = el.files?.[0];
    el.value = '';
    if (!f) return;
    try {
      const n = store.importData(JSON.parse(await f.text()));
      S.scope = null;
      toast(t('profile.imported', { n }));
      render();
    } catch {
      toast(t('err.import'));
    }
  },
};

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.getAttribute('aria-disabled') === 'true' && el.dataset.action !== 'confirm-check' && el.dataset.action !== 'level') return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  ev.preventDefault();
  fn(el, ev);
});

document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-change]');
  if (el && changes[el.dataset.change]) changes[el.dataset.change](el, ev);
});

document.addEventListener('submit', (ev) => {
  const form = ev.target.closest('form[data-submit]');
  if (!form) return;
  ev.preventDefault();
  if (form.dataset.submit === 'profile') { readProfileForm(); toast(t('profile.saved')); }
  else actions[form.dataset.submit]?.(form, ev);
});

document.addEventListener('keydown', (ev) => {
  const dz = ev.target.closest?.('#dropzone');
  if (dz && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); document.getElementById('file-input')?.click(); }
  if (ev.target.matches?.('.value-input') && ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); }
  if (ev.key === 'Escape' && S.chat.voice.phase !== 'idle' && !document.querySelector('dialog[open]')) { ev.preventDefault(); cancelVoice(ctx); }
});

// Drag & drop onto the dropzone (and anywhere on the home screen).
let dragDepth = 0;
const dzEl = () => document.getElementById('dropzone');
document.addEventListener('dragenter', (ev) => {
  if (!dzEl() || !ev.dataTransfer?.types?.includes('Files')) return;
  dragDepth++; dzEl().classList.add('is-drag');
});
document.addEventListener('dragleave', () => {
  if (!dzEl()) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dzEl().classList.remove('is-drag');
});
document.addEventListener('dragover', (ev) => { if (dzEl()) ev.preventDefault(); });
document.addEventListener('drop', (ev) => {
  if (!dzEl()) return;
  ev.preventDefault();
  dragDepth = 0; dzEl().classList.remove('is-drag');
  if (ev.dataTransfer?.files?.length) addFiles(ev.dataTransfer.files);
});

// Paste a screenshot of a report on the home screen.
document.addEventListener('paste', (ev) => {
  if (parseRoute().name !== 'home' || !ev.clipboardData?.files?.length) return;
  addFiles(ev.clipboardData.files);
});

// ---------------------------------------------------------------- boot

initLang(store.getPref('lang', null));
onLangChange(() => { stopSpeaking(); render(); });
window.addEventListener('hashchange', () => {
  // Leaving a screen stops anything still speaking or recording (the camera dialog closes itself).
  stopSpeaking();
  if (parseRoute().name !== 'chat') cancelVoice(ctx, { quiet: true });
  render({ routeChange: true });
});
// The voice list arrives asynchronously: redraw so speaker buttons appear (or hide) correctly.
onVoicesChanged(() => { if (['results', 'chat'].includes(parseRoute().name)) render(); });

render({ routeChange: false });

api.health().then((h) => {
  S.health = h.ok
    ? { status: 'ok', verifier: h.verifier, primary: h.primary, transcribe: h.transcribe }
    : { status: 'down', verifier: 'none', primary: 'gemini', transcribe: false };
  render();
});
